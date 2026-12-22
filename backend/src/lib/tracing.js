// AWS X-Ray instrumentation for SDK clients.
//
// AWS concept: "Tracing: Active" in the template makes Lambda record a trace
// segment for each invocation. That alone shows the function as one block.
// Wrapping an SDK client adds a SUBSEGMENT for every call it makes, so the
// trace also shows "DynamoDB GetItem took 12 ms" or "SQS SendMessage failed".
import AWSXRay from 'aws-xray-sdk-core';

// Outside Lambda (unit tests, local scripts) there is no trace to attach to.
// Ignore that silently instead of logging an error on every SDK call.
AWSXRay.setContextMissingStrategy('IGNORE_ERROR');

export const traced = (client) => AWSXRay.captureAWSv3Client(client);
