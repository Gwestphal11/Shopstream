# ShopStream

Serverless e-commerce order processing platform built on AWS. Designed as a production-ready backend for a high-traffic retail company — handling product catalog, order placement, payment processing, fulfillment, and customer notifications through a fully event-driven architecture.

---

## Architecture

```
                        ┌─────────────────────────────┐
                        │     CloudFront (CDN)         │
                        │  PriceClass_100 (US/EU/CA)   │
                        └────────────┬────────────────┘
                                     │
                              ┌──────┴──────┐
                              │  S3 Bucket  │ (static assets)
                              └─────────────┘

Client (Browser / Mobile)
        │
        │ HTTPS + JWT (Cognito)
        ▼
┌──────────────────────────────┐
│  API Gateway REST API (v1)   │  Rate: 100 req/s | Burst: 200
│  Cognito Authorizer on all   │  Usage plans per client
│  protected routes            │
└────────────┬─────────────────┘
             │
    ┌────────┼─────────────────┐
    ▼        ▼                 ▼
Products  Orders API        Users
 Lambda    Lambda           Lambda
    │          │
    │          │ StartExecution
    │          ▼
    │   ┌─────────────────────────────────────────┐
    │   │     Step Functions State Machine         │
    │   │                                          │
    │   │  PENDING ──► ValidateOrder               │
    │   │               │ success                  │
    │   │               ▼                          │
    │   │           ProcessPayment ──► (Stripe)    │
    │   │               │ success                  │
    │   │               ▼                          │
    │   │           FulfillOrder ──► SQS Queue     │
    │   │               │                          │
    │   │               ▼                          │
    │   │         NotifyCustomer ──► SNS Topic     │
    │   │               │           (email/SMS)    │
    │   │               ▼                          │
    │   │           DELIVERED                      │
    │   │                                          │
    │   │  On any failure ──► NotifyCustomer       │
    │   │                   ──► FAILED state       │
    │   └─────────────────────────────────────────┘
    │
    ▼
DynamoDB Tables (3)
  shopstream-orders   (GSIs: userId-createdAt, status-createdAt)
  shopstream-products (GSIs: category-price, status-createdAt)
  shopstream-users    (GSI: email)

EventBridge ──► Nightly stuck-order scan (3am UTC)
             ──► State machine FAILED → SNS alert
CloudWatch   ──► Lambda errors, API 5xx, DLQ depth → SNS → Email
CodePipeline ──► GitHub push → CodeBuild → Lambda deploy
```

---

## Stacks (deploy in order)

| # | Stack | File | Key Resources |
|---|-------|------|---------------|
| 1 | Foundation | `foundation/foundation.yaml` | KMS, S3 (static + artifacts), CloudFront, IAM roles |
| 2 | Auth | `auth/auth.yaml` | Cognito User Pool, groups, REST API, usage plans |
| 3 | Data | `data/data.yaml` | DynamoDB orders/products/users tables + GSIs |
| 4 | Orders | `orders/orders.yaml` | Step Functions, SQS, SNS, 4x Lambda handlers |
| 5 | API | `api/api.yaml` | API Gateway routes, 3x Lambda handlers |
| 6 | Pipeline | `pipeline/pipeline.yaml` | CodePipeline, CodeBuild |
| 7 | Monitoring | `monitoring/monitoring.yaml` | CloudWatch alarms, EventBridge rules |

---

## API Endpoints

| Method | Route | Auth | Description |
|--------|-------|------|-------------|
| GET | `/products` | None | List products (filter by `?category=`) |
| GET | `/products/{productId}` | None | Get a single product |
| POST | `/orders` | JWT | Place an order → triggers state machine |
| GET | `/orders` | JWT | List caller's orders (newest first) |
| GET | `/orders/{orderId}` | JWT | Get a specific order |
| GET | `/users/me` | JWT | Get caller's profile |
| PUT | `/users/me` | JWT | Update caller's profile |

---

## Order Lifecycle (Step Functions)

```
PENDING → VALIDATED → PROCESSING → SHIPPED → DELIVERED
                   ↘              ↘
               PAYMENT_FAILED   CANCELLED
                   ↘
               VALIDATION_FAILED
```

Every state transition is logged in CloudWatch. Each task has automatic retry with exponential backoff. Every failure path notifies the customer via SNS before the execution ends — no silent failures.

---

## Key Design Decisions

**Why Step Functions instead of one big Lambda?**
Each stage of order processing is isolated. If payment succeeds but fulfillment fails, the state machine retries only fulfillment — it doesn't re-charge the customer. Visibility into exactly which step failed is immediate from the AWS console.

**Why DynamoDB with GSIs instead of RDS?**
Order reads are always by a known key (orderId or userId). DynamoDB's GSIs give O(1) lookups on those access patterns at any scale. RDS would add ~$15-30/month of idle cost with no benefit for this data shape.

**Why SQS between fulfillment and the warehouse?**
Decouples order confirmation from warehouse capacity. If the warehouse system is slow or offline, orders queue safely in SQS instead of timing out. The DLQ catches anything that fails after 3 retries.

**Why `DeploymentMode` parameter?**
The foundation stack accepts `demo` or `production`. In production mode, the architecture swaps to ECS Fargate, Aurora MySQL Multi-AZ, and ElastiCache — the full enterprise stack. This flag makes the cost tradeoff explicit and lets the same templates serve both environments.

---

## Deploy

```bash
# 1. Deploy foundation (creates S3, CloudFront, KMS, IAM)
aws cloudformation deploy \
  --template-file shopstream-infrastructure/foundation/foundation.yaml \
  --stack-name shopstream-foundation \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides DeploymentMode=demo

# 2. Auth (Cognito + REST API)
aws cloudformation deploy \
  --template-file shopstream-infrastructure/auth/auth.yaml \
  --stack-name shopstream-auth

# 3. Data (DynamoDB tables)
aws cloudformation deploy \
  --template-file shopstream-infrastructure/data/data.yaml \
  --stack-name shopstream-data \
  --capabilities CAPABILITY_NAMED_IAM

# 4. Orders (Step Functions + Lambda)
aws cloudformation deploy \
  --template-file shopstream-infrastructure/orders/orders.yaml \
  --stack-name shopstream-orders \
  --capabilities CAPABILITY_NAMED_IAM

# 5. API (routes + Lambda)
aws cloudformation deploy \
  --template-file shopstream-infrastructure/api/api.yaml \
  --stack-name shopstream-api \
  --capabilities CAPABILITY_NAMED_IAM

# 6. Pipeline (CI/CD — requires GitHub connection ARN)
aws cloudformation deploy \
  --template-file shopstream-infrastructure/pipeline/pipeline.yaml \
  --stack-name shopstream-pipeline \
  --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides \
      GitHubOwner=<your-github-username> \
      GitHubConnectionArn=<codestar-connection-arn>

# 7. Monitoring
aws cloudformation deploy \
  --template-file shopstream-infrastructure/monitoring/monitoring.yaml \
  --stack-name shopstream-monitoring \
  --parameter-overrides AlertEmail=<your-email>
```

---

## Cost Estimate (demo mode)

| Service | Monthly Cost |
|---------|-------------|
| Lambda (7 functions) | $0 — well within 1M free req/month |
| API Gateway REST API | $0 — within free tier |
| DynamoDB (3 tables + GSIs) | $0 — PAY_PER_REQUEST, within free tier |
| S3 (static + artifacts) | $0 |
| CloudFront | $0 — within free tier |
| Cognito | $0 — within 50K MAU free tier |
| Step Functions | $0 — within 4K transitions/month free |
| SQS / SNS | $0 — within free tier |
| EventBridge | $0 — within free tier |
| KMS CMK | ~$1/month |
| CodePipeline (1 pipeline) | ~$1/month |
| **Total** | **~$2/month** |
