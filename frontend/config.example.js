// Template for frontend/config.js.
//
// The real config.js is generated from the CloudFormation stack outputs by
//   ./scripts/write-frontend-config.sh
// and is git-ignored because its values are specific to one deployment.
// To fill it in by hand instead: copy this file to config.js and edit it.
window.APP_CONFIG = {
  region: "ap-south-1",
  apiUrl: "https://YOUR_API_ID.execute-api.ap-south-1.amazonaws.com/prod",
  userPoolId: "ap-south-1_XXXXXXXXX",
  userPoolClientId: "xxxxxxxxxxxxxxxxxxxxxxxxxx",
};
