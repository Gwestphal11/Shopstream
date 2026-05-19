const { DynamoDBClient, GetItemCommand, QueryCommand, ScanCommand } = require('@aws-sdk/client-dynamodb');
const { unmarshall } = require('@aws-sdk/util-dynamodb');

const dynamo = new DynamoDBClient({});
const PRODUCTS_TABLE = process.env.PRODUCTS_TABLE;

exports.handler = async (event) => {
  const method = event.httpMethod;
  const productId = event.pathParameters?.productId;
  const qs = event.queryStringParameters || {};

  if (method === 'GET' && productId) {
    return getProduct(productId);
  }

  if (method === 'GET') {
    return listProducts(qs.category, qs.limit);
  }

  return respond(405, { message: 'Method not allowed' });
};

async function getProduct(productId) {
  const result = await dynamo.send(new GetItemCommand({
    TableName: PRODUCTS_TABLE,
    Key: { productId: { S: productId } },
  }));

  if (!result.Item) return respond(404, { message: 'Product not found' });
  return respond(200, unmarshall(result.Item));
}

async function listProducts(category, limit = '20') {
  let result;

  if (category) {
    result = await dynamo.send(new QueryCommand({
      TableName: PRODUCTS_TABLE,
      IndexName: 'category-price-index',
      KeyConditionExpression: 'category = :cat',
      FilterExpression: '#s = :active',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: {
        ':cat': { S: category },
        ':active': { S: 'ACTIVE' },
      },
      Limit: parseInt(limit, 10),
    }));
  } else {
    result = await dynamo.send(new QueryCommand({
      TableName: PRODUCTS_TABLE,
      IndexName: 'status-createdAt-index',
      KeyConditionExpression: '#s = :active',
      ExpressionAttributeNames: { '#s': 'status' },
      ExpressionAttributeValues: { ':active': { S: 'ACTIVE' } },
      Limit: parseInt(limit, 10),
      ScanIndexForward: false,
    }));
  }

  const products = (result.Items || []).map(unmarshall);
  return respond(200, { products, count: products.length });
}

function respond(statusCode, body) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}
