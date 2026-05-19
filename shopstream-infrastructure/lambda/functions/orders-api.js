const { DynamoDBClient, GetItemCommand, QueryCommand, PutItemCommand } = require('@aws-sdk/client-dynamodb');
const { SFNClient, StartExecutionCommand } = require('@aws-sdk/client-sfn');
const { marshall, unmarshall } = require('@aws-sdk/util-dynamodb');
const { randomUUID } = require('crypto');

const dynamo = new DynamoDBClient({});
const sfn = new SFNClient({});

const ORDERS_TABLE = process.env.ORDERS_TABLE;
const STATE_MACHINE_ARN = process.env.STATE_MACHINE_ARN;

exports.handler = async (event) => {
  const method = event.httpMethod;
  const orderId = event.pathParameters?.orderId;
  const userId = event.requestContext?.authorizer?.claims?.sub;

  if (!userId) return respond(401, { message: 'Unauthorized' });

  if (method === 'POST' && !orderId) return createOrder(event, userId);
  if (method === 'GET' && orderId)   return getOrder(orderId, userId);
  if (method === 'GET' && !orderId)  return listOrders(userId);

  return respond(405, { message: 'Method not allowed' });
};

async function createOrder(event, userId) {
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return respond(400, { message: 'Invalid JSON body' });
  }

  const { items, shippingAddress } = body;
  if (!items?.length || !shippingAddress) {
    return respond(400, { message: 'items and shippingAddress are required' });
  }

  const orderId = randomUUID();
  const createdAt = new Date().toISOString();

  // Write a PENDING record immediately so the order exists
  // before the state machine starts — prevents race conditions
  // if the client polls for the order before the first Lambda runs.
  await dynamo.send(new PutItemCommand({
    TableName: ORDERS_TABLE,
    Item: marshall({
      orderId,
      userId,
      items,
      shippingAddress,
      status: 'PENDING',
      createdAt,
      updatedAt: createdAt,
    }),
    ConditionExpression: 'attribute_not_exists(orderId)', // idempotency guard
  }));

  // Start Step Functions execution — non-blocking, returns immediately
  await sfn.send(new StartExecutionCommand({
    stateMachineArn: STATE_MACHINE_ARN,
    name: orderId,  // execution name = orderId ensures idempotency
    input: JSON.stringify({ orderId, userId, items, shippingAddress }),
  }));

  return respond(202, { orderId, status: 'PENDING', message: 'Order submitted for processing' });
}

async function getOrder(orderId, userId) {
  const result = await dynamo.send(new GetItemCommand({
    TableName: ORDERS_TABLE,
    Key: marshall({ orderId }),
  }));

  if (!result.Item) return respond(404, { message: 'Order not found' });

  const order = unmarshall(result.Item);

  // Enforce ownership — users can only see their own orders
  if (order.userId !== userId) return respond(403, { message: 'Forbidden' });

  return respond(200, order);
}

async function listOrders(userId) {
  const result = await dynamo.send(new QueryCommand({
    TableName: ORDERS_TABLE,
    IndexName: 'userId-createdAt-index',
    KeyConditionExpression: 'userId = :uid',
    ExpressionAttributeValues: marshall({ ':uid': userId }),
    ScanIndexForward: false,  // newest first
    Limit: 20,
  }));

  const orders = (result.Items || []).map(unmarshall);
  return respond(200, { orders, count: orders.length });
}

function respond(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}
