const { SNSClient, PublishCommand } = require('@aws-sdk/client-sns');
const { DynamoDBClient, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall } = require('@aws-sdk/util-dynamodb');

const sns = new SNSClient({});
const dynamo = new DynamoDBClient({});
const ORDERS_TABLE = process.env.ORDERS_TABLE;
const NOTIFICATIONS_TOPIC_ARN = process.env.NOTIFICATIONS_TOPIC_ARN;

const MESSAGES = {
  ORDER_CONFIRMED: (id) => `Your order ${id} has been confirmed and is on its way!`,
  PAYMENT_FAILED:  (id) => `We couldn't process payment for order ${id}. Please update your payment method.`,
  VALIDATION_FAILED: (id) => `Order ${id} could not be placed. One or more items may no longer be available.`,
};

exports.handler = async (event) => {
  const { orderId, userId, notificationType, error } = event;

  const message = MESSAGES[notificationType]?.(orderId) ?? `Update on order ${orderId}: ${notificationType}`;

  // Publish to SNS — email/SMS/push subscribers receive this automatically
  await sns.send(new PublishCommand({
    TopicArn: NOTIFICATIONS_TOPIC_ARN,
    Subject: `ShopStream Order Update: ${notificationType}`,
    Message: message,
    MessageAttributes: {
      notificationType: { DataType: 'String', StringValue: notificationType },
      userId:           { DataType: 'String', StringValue: userId },
      orderId:          { DataType: 'String', StringValue: orderId },
    },
  }));

  // Update order status to reflect the final notification state
  const finalStatus = notificationType === 'ORDER_CONFIRMED' ? 'DELIVERED'
    : notificationType === 'PAYMENT_FAILED' ? 'PAYMENT_FAILED'
    : 'CANCELLED';

  await dynamo.send(new UpdateItemCommand({
    TableName: ORDERS_TABLE,
    Key: marshall({ orderId }),
    UpdateExpression: 'SET #s = :status, updatedAt = :now',
    ExpressionAttributeNames: { '#s': 'status' },
    ExpressionAttributeValues: marshall({
      ':status': finalStatus,
      ':now': new Date().toISOString(),
    }),
  }));

  console.log(`Notified user ${userId} — order ${orderId} — type: ${notificationType}`);
  return { orderId, userId, notified: true };
};
