// Runs before every test file: the environment variables the SAM template
// would normally inject into the Lambda functions.
process.env.TABLE_NAME = 'test-links-table';
process.env.USER_INDEX_NAME = 'userId-index';
process.env.CLICK_QUEUE_URL = 'https://sqs.ap-south-1.amazonaws.com/123456789012/test-click-queue';
process.env.ALLOWED_ORIGIN = '*';
process.env.AWS_REGION = 'ap-south-1';
