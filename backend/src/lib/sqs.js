// Shared SQS client + helper for publishing click events.
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { log } from './logger.js';
import { traced } from './tracing.js';

// Tight limits on purpose: recording a click must never hold up a redirect.
// The SDK default would retry 3 times with long timeouts; here a slow or
// failing SQS call gives up after about a second instead.
const client = traced(
  new SQSClient({
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 500, requestTimeout: 1000 },
  }),
);

// Publish "this code was clicked" to the analytics queue.
//
// AWS concept: decoupling with a queue. The redirect only does one fast
// SendMessage; the slower work (updating the counter) happens later in the
// analyticsConsumer Lambda. If the consumer is slow or broken, redirects
// are unaffected and the messages simply wait in the queue.
//
// This function never throws: a lost click is acceptable, a failed redirect
// is not.
export const sendClickEvent = async (code) => {
  try {
    await client.send(
      new SendMessageCommand({
        QueueUrl: process.env.CLICK_QUEUE_URL,
        MessageBody: JSON.stringify({ code, clickedAt: new Date().toISOString() }),
      }),
    );
  } catch (err) {
    log.error('Failed to queue click event', { code, error: err.message });
  }
};
