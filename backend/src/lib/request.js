// Helpers for reading the API Gateway proxy event.

// The signed-in user's ID.
//
// AWS concept: the Cognito authorizer on API Gateway validates the JWT
// (signature, expiry, issuer, audience) BEFORE the Lambda is invoked, then
// passes the token's claims in the event. The Lambda never parses or verifies
// the token itself. "sub" is Cognito's unique, immutable user ID.
export const getUserId = (event) => event.requestContext?.authorizer?.claims?.sub;

// Build the public short URL from the incoming request, e.g.
// https://abc123.execute-api.ap-south-1.amazonaws.com/prod/aZ3kP9x
// (Reading it from the request avoids a circular reference in the template
// between the function and the API that invokes it.)
export const buildShortUrl = (event, code) => {
  const { domainName, stage } = event.requestContext ?? {};
  return `https://${domainName}/${stage}/${code}`;
};
