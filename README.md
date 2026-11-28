# satisfactory-server-aws

Satisfactory dedicated server on AWS, in CDK. No Docker. You pay for compute only while someone plays.

Fork of [feydan/satisfactory-server-aws](https://github.com/feydan/satisfactory-server-aws), rewritten for current CDK, Ubuntu 24.04 and Satisfactory 1.0 ports. The original idea and LICENSE are feydan's.

```
players --UDP 7777, TCP 7777, TCP 8888--> game.example.com (A record, set by the box) --> EC2
friends --HTTPS--> ctl.example.com/<secret>/ (CloudFront) --> Lambda URL --> start / stop / status
```

## What it does
- **On/off page.** A small web page (CloudFront in front of a Lambda Function URL, no API Gateway). It lives under a secret path, so you bookmark the link and need no login. Anyone who has the link can start and stop the server. Press Start, wait about 2 minutes. To rotate the link, change `pageSecret` and redeploy.
- **Stops itself.** The box stops after `idleMinutes` (default 30) with no players. It reads the player count from the local server API. If that fails, it uses the packet rate.
- **Stable name, no Elastic IP.** The box writes its own public IP to a Route53 A record at every boot. The IAM policy allows that one record only.
- **Latest saves.** The page lists the newest save of each game with its time and size, and a download link.
- **Saves in S3.** Synced every 30 minutes and before each stop. A save of the same name is overwritten (no versioning). A new instance restores them on first boot.
- **No SSH.** Use SSM Session Manager. IMDSv2 is required. The disk is encrypted gp3.
- **Updates on every start.** `steamcmd` runs before the server starts, so it matches client versions.

## Cost (ap-south-1, on-demand m6a.large)
About $2.40 per month for the 30 GB disk, plus about $0.09 per running hour. S3, Lambda and CloudFront are close to zero.

## Setup
Needs: AWS CLI with credentials, Node 20+, a Route53 hosted zone, and an ACM certificate in us-east-1 that covers the page domain.

1. `npm install`
2. `cp config.sample.ts config.ts` and fill it in, including a random `pageSecret`. `config.ts` and `cdk.context.json` are gitignored. They hold your account, zone and certificate IDs. Do not commit them.
3. `npx cdk bootstrap` (once per account and region)
4. `npx cdk deploy` (the page link is printed as `PageLink`)

Other options live in `config.ts`: `instanceType`, `experimental` (experimental build), `idleMinutes`, `vpcId` (empty means the default VPC).

## Notes
- Satisfactory has no ARM server, so the instance is x86.
- User data runs on first boot only. Change a live box through SSM, not through the stack.
- Not verified on a live game yet: the player-count API call in `scripts/idle-check.sh` (the packet-rate fallback covers a failure).
