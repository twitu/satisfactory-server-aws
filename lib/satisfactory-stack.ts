import * as fs from 'fs';
import * as path from 'path';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as route53 from 'aws-cdk-lib/aws-route53';
import * as targets from 'aws-cdk-lib/aws-route53-targets';

export interface SatisfactoryProps extends cdk.StackProps {
  zoneName: string;
  hostedZoneId: string;
  gameRecord: string;
  ctlDomain: string;
  certificateArn: string;
  /** Secret path of the on/off page. The bookmarked link is the only credential. */
  pageSecret: string;
  /** Optional. Leave empty to use the default VPC of the region. */
  vpcId?: string;
  instanceType: string;
  experimental: boolean;
  idleMinutes: number;
}

const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'scripts', f), 'utf8').trimEnd();

export class SatisfactoryStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: SatisfactoryProps) {
    super(scope, id, props);

    if (!/^[A-Za-z0-9_-]{10,}$/.test(props.pageSecret)) throw new Error('pageSecret in config.ts must be 10+ URL-safe characters');

    // Default VPC unless a vpcId is configured. The default VPC has no owner stack,
    // so no other stack can break this one.
    const vpc = props.vpcId
      ? ec2.Vpc.fromLookup(this, 'Vpc', { vpcId: props.vpcId })
      : ec2.Vpc.fromLookup(this, 'Vpc', { isDefault: true });
    const zone = route53.HostedZone.fromHostedZoneAttributes(this, 'Zone', {
      hostedZoneId: props.hostedZoneId, zoneName: props.zoneName,
    });

    // Saves. Not versioned: a sync overwrites a save of the same name. Kept on stack delete.
    const saves = new s3.Bucket(this, 'Saves', {
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
    });

    const sg = new ec2.SecurityGroup(this, 'Sg', { vpc, description: 'Satisfactory game ports' });
    sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.udp(7777), 'Game');
    sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(7777), 'API');
    sg.addIngressRule(ec2.Peer.anyIpv4(), ec2.Port.tcp(8888), 'Reliable messaging');

    const role = new iam.Role(this, 'Role', {
      assumedBy: new iam.ServicePrincipal('ec2.amazonaws.com'),
      managedPolicies: [iam.ManagedPolicy.fromAwsManagedPolicyName('AmazonSSMManagedInstanceCore')],
    });
    saves.grantReadWrite(role);
    // The box updates its own DNS record, and only that record.
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['route53:ChangeResourceRecordSets'],
      resources: [`arn:aws:route53:::hostedzone/${props.hostedZoneId}`],
      conditions: {
        'ForAllValues:StringEquals': { 'route53:ChangeResourceRecordSetsNormalizedRecordNames': [props.gameRecord] },
      },
    }));
    // The box stops itself when idle. The tag scopes this to the game instance.
    const tagCond = { StringEquals: { 'aws:ResourceTag/app': 'satisfactory' } };
    role.addToPolicy(new iam.PolicyStatement({
      actions: ['ec2:StopInstances'],
      resources: [`arn:aws:ec2:${this.region}:${this.account}:instance/*`],
      conditions: tagCond,
    }));

    // Env file read by the helper scripts, then the first-boot script with helpers inlined.
    const userData = ec2.UserData.forLinux();
    userData.addCommands(
      `cat > /etc/satisfactory.env <<'ENVEOF'`,
      `SAVE_BUCKET=${saves.bucketName}`,
      `ZONE_ID=${props.hostedZoneId}`,
      `GAME_RECORD=${props.gameRecord}`,
      `AWS_REGION=${this.region}`,
      `IDLE_MINUTES=${props.idleMinutes}`,
      `STEAM_BETA="${props.experimental ? '-beta experimental' : ''}"`,
      `ENVEOF`,
      read('bootstrap.sh')
        .replace('@@IDLE@@', read('idle-check.sh'))
        .replace('@@BACKUP@@', read('backup.sh'))
        .replace('@@DNS@@', read('dns-update.sh')),
    );

    const instance = new ec2.Instance(this, 'SatisfactoryServer', {
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PUBLIC },
      instanceType: new ec2.InstanceType(props.instanceType),
      // Satisfactory has no ARM server build, so this stays x86. Ubuntu packages steamcmd.
      // Cached in cdk.context.json, so a new AMI never replaces the box (and its disk) by surprise.
      machineImage: ec2.MachineImage.fromSsmParameter(
        '/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp3/ami-id',
        { os: ec2.OperatingSystemType.LINUX, cachedInContext: true },
      ),
      blockDevices: [{ deviceName: '/dev/sda1', volume: ec2.BlockDeviceVolume.ebs(30, { volumeType: ec2.EbsDeviceVolumeType.GP3, encrypted: true }) }],
      securityGroup: sg,
      role,
      userData,
      requireImdsv2: true,
      userDataCausesReplacement: false,
    });
    cdk.Tags.of(instance).add('app', 'satisfactory');

    // On/off page: Function URL behind a small CloudFront on the existing wildcard certificate.
    const ctl = new lambda.Function(this, 'Ctl', {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'ctl.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '..', 'lambda')),
      timeout: cdk.Duration.seconds(15),
      environment: { INSTANCE_ID: instance.instanceId, SECRET: props.pageSecret, GAME_RECORD: props.gameRecord, SAVES_BUCKET: saves.bucketName },
    });
    ctl.addToRolePolicy(new iam.PolicyStatement({ actions: ['ec2:DescribeInstances'], resources: ['*'] }));
    ctl.addToRolePolicy(new iam.PolicyStatement({
      actions: ['ec2:StartInstances', 'ec2:StopInstances'],
      resources: [`arn:aws:ec2:${this.region}:${this.account}:instance/${instance.instanceId}`],
    }));
    saves.grantRead(ctl, 'saves/*');
    const fnUrl = ctl.addFunctionUrl({ authType: lambda.FunctionUrlAuthType.NONE });

    const dist = new cloudfront.Distribution(this, 'Cdn', {
      comment: 'Satisfactory on/off page',
      domainNames: [props.ctlDomain],
      certificate: acm.Certificate.fromCertificateArn(this, 'Cert', props.certificateArn),
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: new origins.FunctionUrlOrigin(fnUrl),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
        originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
        allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      },
    });
    new route53.ARecord(this, 'CtlRecord', {
      zone, recordName: props.ctlDomain,
      target: route53.RecordTarget.fromAlias(new targets.CloudFrontTarget(dist)),
    });

    new cdk.CfnOutput(this, 'PageLink', { value: `https://${props.ctlDomain}/${props.pageSecret}/` });
    new cdk.CfnOutput(this, 'GameAddress', { value: props.gameRecord });
    new cdk.CfnOutput(this, 'SavesBucket', { value: saves.bucketName });
  }
}
