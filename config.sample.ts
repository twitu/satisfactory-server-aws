// Copy to config.ts (gitignored) and fill in. Nothing in this file may be committed with real values.
export const Config = {
  account: '123456789012',
  region: 'ap-south-1',
  // Route53 hosted zone that holds both names below.
  zoneName: 'example.com',
  hostedZoneId: 'Z0000000000000000000',
  // Game address. The server sets this A record itself at every boot.
  gameRecord: 'satisfactory.example.com',
  // On/off web page.
  ctlDomain: 'factory.example.com',
  // ACM certificate in us-east-1 that covers ctlDomain (used by CloudFront).
  certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/00000000-0000-0000-0000-000000000000',
  // Secret path of the on/off page: https://<ctlDomain>/<pageSecret>/ . Make it random (10+ characters):
  //   node -e "console.log(require('crypto').randomBytes(8).toString('base64url'))"
  pageSecret: 'change-me-to-a-long-random-string',
  // Optional. Empty means the default VPC.
  vpcId: '',
  instanceType: 'm6a.large',
  experimental: false,
  idleMinutes: 30,
};
