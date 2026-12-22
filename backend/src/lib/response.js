// Builders for API Gateway "Lambda proxy integration" responses.
//
// AWS concept: with proxy integration, API Gateway passes the response through
// untouched, so the Lambda itself must return { statusCode, headers, body }
// AND the CORS headers. (API Gateway only answers the OPTIONS preflight for us.)

const corsHeaders = () => ({
  'Access-Control-Allow-Origin': process.env.ALLOWED_ORIGIN || '*',
});

// JSON response, e.g. json(400, { message: 'Invalid URL' })
export const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', ...corsHeaders() },
  body: JSON.stringify(body),
});

// 301 redirect to the original URL.
// Browsers cache 301s aggressively; "no-store" makes them come back to us
// every time, so each click is still seen (needed for click analytics later).
export const redirect = (location) => ({
  statusCode: 301,
  headers: { Location: location, 'Cache-Control': 'no-store', ...corsHeaders() },
  body: '',
});
