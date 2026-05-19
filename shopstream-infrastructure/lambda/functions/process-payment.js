const { DynamoDBClient, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});
const ORDERS_TABLE = process.env.ORDERS_TABLE;

// In production this calls Stripe. For the demo it simulates success.
// The idempotency key (orderId) ensures a retry never double-charges.
exports.handler = async (event) => {
  const { orderId, userId, totalAmount } = event;

  // Simulate Stripe charge — replace with real Stripe SDK call in production
  const paymentIntentId = `pi_demo_${orderId.replace(/-/g, '').slice(0, 16)}`;
  const charged = simulateStripeCharge(totalAmount, paymentIntentId);

  if (!charged.success) {
    throw new PaymentDeclinedError(`Payment declined: ${charged.reason}`);
  }

  await dynamo.send(new UpdateItemCommand({
    TableName: ORDERS_TABLE,
    Key: marshall({ orderId }),
    UpdateExpression: 'SET #s = :status, paymentIntentId = :pid, updatedAt = :now',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: marshall({
      ':status': 'PROCESSING',
      ':pid': paymentIntentId,
      ':now': new Date().toISOString(),
    }),
  }));

  return { orderId, userId, paymentIntentId, charged: true };
};

function simulateStripeCharge(amount, idempotencyKey) {
  // Demo: always succeeds. In production: call Stripe API with idempotencyKey.
  console.log(`Charging $${amount} with idempotency key ${idempotencyKey}`);
  return { success: true };
}

class PaymentDeclinedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PaymentDeclinedError';
  }
}
