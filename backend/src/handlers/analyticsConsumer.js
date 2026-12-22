// SQS consumer: reads click events in batches and increments the click
// counter of each link.
//
// Triggered by an SQS event source mapping: the Lambda service polls the
// queue for us and invokes this function with up to 10 messages at a time.
import { UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { docClient, tableName } from '../lib/dynamo.js';
import { log } from '../lib/logger.js';

// Count one click. Throws if the message is malformed or DynamoDB fails.
const processRecord = async (record) => {
  const { code } = JSON.parse(record.body);
  if (typeof code !== 'string' || code === '') {
    throw new Error('Message has no "code"');
  }

  try {
    await docClient.send(
      new UpdateCommand({
        TableName: tableName(),
        Key: { code },
        // AWS concept: atomic counter. ADD increments on the server in one
        // step, so concurrent consumers never overwrite each other's counts
        // (which a read-then-write "clicks = clicks + 1" in code could).
        UpdateExpression: 'ADD clicks :one',
        // UpdateItem creates the item if it is missing. This condition stops
        // a click for a deleted/expired link from creating an empty item.
        ConditionExpression: 'attribute_exists(code)',
        ExpressionAttributeValues: { ':one': 1 },
      }),
    );
  } catch (err) {
    // The link no longer exists: nothing to count, and retrying will not help.
    if (err.name === 'ConditionalCheckFailedException') {
      log.info('Click for a link that no longer exists, skipping', { code });
      return;
    }
    throw err;
  }
};

export const handler = async (event) => {
  const batchItemFailures = [];

  for (const record of event.Records) {
    try {
      await processRecord(record);
    } catch (err) {
      log.error('Failed to process click event', { messageId: record.messageId, error: err.message });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  log.info('Batch processed', {
    received: event.Records.length,
    failed: batchItemFailures.length,
  });

  // AWS concept: partial batch response (ReportBatchItemFailures).
  // Without it, ONE failed message makes the whole batch return to the queue,
  // so the messages that succeeded are processed (and counted) again.
  // With it, we report only the failed message IDs: the rest are deleted,
  // and only the failures are retried. After maxReceiveCount tries SQS moves
  // them to the dead-letter queue.
  return { batchItemFailures };
};
