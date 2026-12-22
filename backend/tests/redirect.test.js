import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { handler } from '../src/handlers/redirect.js';

const ddbMock = mockClient(DynamoDBDocumentClient);
const sqsMock = mockClient(SQSClient);

// Minimal API Gateway proxy event for GET /{code}.
const makeEvent = (code) => ({ pathParameters: { code } });

const nowSeconds = () => Math.floor(Date.now() / 1000);

beforeEach(() => {
  ddbMock.reset();
  sqsMock.reset();
  sqsMock.on(SendMessageCommand).resolves({ MessageId: 'msg-1' });
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('GET /{code}', () => {
  test('redirects with 301 and a Location header when the code exists', async () => {
    ddbMock.on(GetCommand).resolves({
      Item: { code: 'aZ3kP9x', url: 'https://example.com/long', ttl: nowSeconds() + 3600 },
    });

    const res = await handler(makeEvent('aZ3kP9x'));

    expect(res.statusCode).toBe(301);
    expect(res.headers.Location).toBe('https://example.com/long');
    expect(ddbMock.commandCalls(GetCommand)[0].args[0].input).toEqual({
      TableName: 'test-links-table',
      Key: { code: 'aZ3kP9x' },
    });
  });

  test('queues a click event for the analytics consumer', async () => {
    ddbMock.on(GetCommand).resolves({
      Item: { code: 'aZ3kP9x', url: 'https://example.com', ttl: nowSeconds() + 3600 },
    });

    await handler(makeEvent('aZ3kP9x'));

    const calls = sqsMock.commandCalls(SendMessageCommand);
    expect(calls).toHaveLength(1);
    const input = calls[0].args[0].input;
    expect(input.QueueUrl).toBe('https://sqs.ap-south-1.amazonaws.com/123456789012/test-click-queue');
    expect(JSON.parse(input.MessageBody)).toEqual({ code: 'aZ3kP9x', clickedAt: expect.any(String) });
  });

  test('still redirects when SQS is failing', async () => {
    ddbMock.on(GetCommand).resolves({
      Item: { code: 'aZ3kP9x', url: 'https://example.com', ttl: nowSeconds() + 3600 },
    });
    sqsMock.on(SendMessageCommand).rejects(new Error('SQS is down'));

    const res = await handler(makeEvent('aZ3kP9x'));

    expect(res.statusCode).toBe(301);
    expect(res.headers.Location).toBe('https://example.com');
  });

  test('returns 404 when the code does not exist', async () => {
    ddbMock.on(GetCommand).resolves({});

    const res = await handler(makeEvent('missing'));

    expect(res.statusCode).toBe(404);
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0); // no click to count
  });

  test('returns 404 when the link has expired but TTL has not deleted it yet', async () => {
    ddbMock.on(GetCommand).resolves({
      Item: { code: 'aZ3kP9x', url: 'https://example.com', ttl: nowSeconds() - 10 },
    });

    const res = await handler(makeEvent('aZ3kP9x'));

    expect(res.statusCode).toBe(404);
    expect(res.headers.Location).toBeUndefined();
    expect(sqsMock.commandCalls(SendMessageCommand)).toHaveLength(0);
  });

  test.each([['favicon.ico'], ['ab'], ['way-too-long-code']])(
    'returns 404 for malformed code "%s" without reading DynamoDB',
    async (code) => {
      const res = await handler(makeEvent(code));

      expect(res.statusCode).toBe(404);
      expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0);
    },
  );

  test('returns 404 when the path parameter is missing', async () => {
    const res = await handler({ pathParameters: null });

    expect(res.statusCode).toBe(404);
  });

  test('returns 500 when DynamoDB fails', async () => {
    ddbMock.on(GetCommand).rejects(new Error('Service unavailable'));

    const res = await handler(makeEvent('aZ3kP9x'));

    expect(res.statusCode).toBe(500);
  });
});
