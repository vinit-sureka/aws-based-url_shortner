// Structured JSON logging.
//
// AWS concept: anything a Lambda writes to stdout lands in CloudWatch Logs.
// One JSON object per line lets CloudWatch Logs Insights filter on fields,
// e.g.  fields @timestamp, message | filter level = "ERROR"
const write = (level, message, fields = {}) => {
  console.log(JSON.stringify({ level, message, ...fields }));
};

export const log = {
  info: (message, fields) => write('INFO', message, fields),
  error: (message, fields) => write('ERROR', message, fields),
};
