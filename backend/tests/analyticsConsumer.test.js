import { beforeEach, describe, expect, jest, test } from '@jest/globals';
import { mockClient } from 'aws-sdk-client-mock';
import { ConditionalCheckFailedException } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { handler } from '../src/handlers/analyticsConsumer.js';

const ddbMock = mockClient(DynamoDBDocumentClient);

// One SQS record as Lambda delivers it.
const record = (messageId, body) => ({
  messageId,
  body: typeof body === 'string' ? body : JSON.stringify(body),
});
const makeEvent = (...records) => ({ Records: records });

beforeEach(() => {
  ddbMock.reset();
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

describe('analyticsConsumer', () => {
  test('increments the click counter atomically for each message', async () => {
    ddbMock.on(UpdateCommand).resolves({});

    const res = await handler(makeEvent(record('m1', { code: 'aZ3kP9x' }), record('m2', { code: 'bbbbbbb' })));

    expect(res).toEqual({ batchItemFailures: [] });
    const calls = ddbMock.commandCalls(UpdateCommand);
    expect(calls).toHaveLength(2);
    expect(calls[0].args[0].input).toEqual({
      TableName: 'test-links-table',
      Key: { code: 'aZ3kP9x' },
      UpdateExpression: 'ADD clicks :one',
      ConditionExpression: 'attribute_exists(code)',
      ExpressionAttributeValues: { ':one': 1 },
    });
    expect(calls[1].args[0].input.Key).toEqual({ code: 'bbbbbbb' });
  });

  test('reports only the failed message, not the whole batch', async () => {
    ddbMock.on(UpdateCommand).resolves({});
    ddbMock.on(UpdateCommand, { Key: { code: 'failing' } }).rejects(new Error('Throttled'));

    const res = await handler(
      makeEvent(record('m1', { code: 'okay111' }), record('m2', { code: 'failing' }), record('m3', { code: 'okay222' })),
    );

    expect(res).toEqual({ batchItemFailures: [{ itemIdentifier: 'm2' }] });
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(3); // later messages still processed
  });

  test('skips (does not retry) a click for a link that no longer exists', async () => {
    ddbMock
      .on(UpdateCommand)
      .rejects(new ConditionalCheckFailedException({ message: 'The conditional request failed', $metadata: {} }));

    const res = await handler(makeEvent(record('m1', { code: 'deleted' })));

    expect(res).toEqual({ batchItemFailures: [] });
  });

  test.each([
    ['malformed JSON', '{not json'],
    ['a missing code', { clickedAt: '2026-01-01T00:00:00.000Z' }],
    ['a non-string code', { code: 42 }],
  ])('reports a message with %s as failed so it ends up in the DLQ', async (_name, body) => {
    const res = await handler(makeEvent(record('bad', body)));

    expect(res).toEqual({ batchItemFailures: [{ itemIdentifier: 'bad' }] });
    expect(ddbMock.commandCalls(UpdateCommand)).toHaveLength(0);
  });
});
