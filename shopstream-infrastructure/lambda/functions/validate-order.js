const { DynamoDBClient, GetItemCommand, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall, unmarshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});
const ORDERS_TABLE = process.env.ORDERS_TABLE;
const PRODUCTS_TABLE = process.env.PRODUCTS_TABLE;
const USERS_TABLE = process.env.USERS_TABLE;

// Called by Step Functions — input is the raw state machine payload
exports.handler = async (event) => {
  const { orderId, userId, items } = event;

  // 1. Confirm the user exists
  const userResult = await dynamo.send(new GetItemCommand({
    TableName: USERS_TABLE,
    Key: marshall({ userId }),
  }));
  if (!userResult.Item) throw new ValidationError('User account not found');

  // 2. Validate each product exists and is still active
  let totalAmount = 0;
  for (const item of items) {
    const productResult = await dynamo.send(new GetItemCommand({
      TableName: PRODUCTS_TABLE,
      Key: marshall({ productId: item.productId }),
    }));

    if (!productResult.Item) {
      throw new ValidationError(`Product ${item.productId} not found`);
    }

    const product = unmarshall(productResult.Item);
    if (product.status !== 'ACTIVE') {
      throw new ValidationError(`Product ${item.productId} is no longer available`);
    }

    totalAmount += product.price * item.quantity;
  }

  // 3. Update order with validated total
  await dynamo.send(new UpdateItemCommand({
    TableName: ORDERS_TABLE,
    Key: marshall({ orderId }),
    UpdateExpression: 'SET #s = :status, totalAmount = :total, updatedAt = :now',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: marshall({
      ':status': 'VALIDATED',
      ':total': totalAmount,
      ':now': new Date().toISOString(),
    }),
  }));

  return { orderId, userId, totalAmount, validated: true };
};

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
  }
}
