const { DynamoDBClient, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
const { marshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});
const sqs = new SQSClient({});
const ORDERS_TABLE = process.env.ORDERS_TABLE;
const FULFILLMENT_QUEUE_URL = process.env.FULFILLMENT_QUEUE_URL;

exports.handler = async (event) => {
  const { orderId, userId, paymentIntentId } = event;

  // Send to warehouse fulfillment queue
  await sqs.send(new SendMessageCommand({
    QueueUrl: FULFILLMENT_QUEUE_URL,
    MessageBody: JSON.stringify({ orderId, userId, paymentIntentId }),
    MessageGroupId: orderId,  // keeps order messages in sequence if using FIFO
    MessageDeduplicationId: orderId,
  }));

  await dynamo.send(new UpdateItemCommand({
    TableName: ORDERS_TABLE,
    Key: marshall({ orderId }),
    UpdateExpression: 'SET #s = :status, updatedAt = :now',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: marshall({
      ':status': 'SHIPPED',
      ':now': new Date().toISOString(),
    }),
  }));

  return { orderId, userId, fulfilled: true };
};
