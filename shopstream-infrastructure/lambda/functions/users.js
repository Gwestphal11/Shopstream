const { DynamoDBClient, GetItemCommand, PutItemCommand, UpdateItemCommand } = require('@aws-sdk/client-dynamodb');
const { marshall, unmarshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});
const USERS_TABLE = process.env.USERS_TABLE;

exports.handler = async (event) => {
  const method = event.httpMethod;
  const userId = event.requestContext?.authorizer?.claims?.sub;
  const email  = event.requestContext?.authorizer?.claims?.email;

  if (!userId) return respond(401, { message: 'Unauthorized' });

  if (method === 'GET') return getUser(userId);
  if (method === 'PUT') return updateUser(event, userId, email);

  return respond(405, { message: 'Method not allowed' });
};

async function getUser(userId) {
  const result = await dynamo.send(new GetItemCommand({
    TableName: USERS_TABLE,
    Key: marshall({ userId }),
  }));

  if (!result.Item) return respond(404, { message: 'User profile not found' });
  return respond(200, unmarshall(result.Item));
}

async function updateUser(event, userId, email) {
  let body;
  try {
    body = JSON.parse(event.body || '{}');
  } catch {
    return respond(400, { message: 'Invalid JSON body' });
  }

  const { givenName, familyName, shippingAddress } = body;
  const now = new Date().toISOString();

  await dynamo.send(new PutItemCommand({
    TableName: USERS_TABLE,
    Item: marshall({
      userId,
      email,
      givenName:       givenName || '',
      familyName:      familyName || '',
      shippingAddress: shippingAddress || {},
      updatedAt:       now,
    }),
  }));

  return respond(200, { userId, updated: true });
}

function respond(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}
