import * as cdk from 'aws-cdk-lib';
import { SatisfactoryStack } from '../lib/satisfactory-stack';

let Config: typeof import('../config.sample').Config;
try {
  Config = require('../config').Config;
} catch {
  throw new Error('Missing config.ts. Copy config.sample.ts to config.ts and fill it in.');
}

const app = new cdk.App();
new SatisfactoryStack(app, 'SatisfactoryStack', {
  // Vpc.fromLookup needs an explicit account and region.
  env: { account: Config.account, region: Config.region },
  ...Config,
});
