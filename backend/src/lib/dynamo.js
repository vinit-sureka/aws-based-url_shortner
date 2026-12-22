// Shared DynamoDB client.
//
// AWS concept: create SDK clients OUTSIDE the handler. Lambda reuses the same
// execution environment for later ("warm") invocations, so the client and its
// TCP connections are created once per container instead of once per request.
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { traced } from './tracing.js';

// traced(): every DynamoDB call shows up as a subsegment in X-Ray.
const client = traced(new DynamoDBClient({}));

// The Document client lets us use plain JS objects ({ code: 'abc' })
// instead of DynamoDB's typed JSON ({ code: { S: 'abc' } }).
export const docClient = DynamoDBDocumentClient.from(client);

// Table name is injected by the SAM template as an environment variable.
export const tableName = () => process.env.TABLE_NAME;
