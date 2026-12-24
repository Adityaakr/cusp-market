/**
 * AWS EC2 through the `aws` command and its own login. For a fleet, use the Terraform module instead.
 * The security group is the account's default one: the node needs no inbound port.
 */
import { CloudError, redact, tool, type CloudProvider, type Ctx, type Plan } from "../provider";
import { gpuName, type LaunchSpec, MACHINE_DISK_GB } from "../spec";
import { userData } from "../userdata";

const how = "https://docs.aws.amazon.com/cli, then aws configure";
/** AWS's Ubuntu 24.04 GPU image: NVIDIA driver, Docker and the container toolkit are already there. */
export const AWS_AMI = "resolve:ssm:/aws/service/deeplearning/ami/x86_64/base-oss-nvidia-driver-gpu-ubuntu-24.04/latest/ami-id";

const regionOf = (s: { region?: string }, c?: Ctx) => s.region ?? c?.env.AWS_REGION ?? c?.env.AWS_DEFAULT_REGION ?? "us-east-1";

export function runInstances(s: LaunchSpec, region: string, userDataPath: string): string[] {
  const tags = `Tags=[{Key=Name,Value=${s.name}},{Key=cusp-node,Value=${s.name}}]`;
  return [
    "ec2", "run-instances", "--region", region, "--output", "json",
    "--image-id", AWS_AMI,
    "--instance-type", s.instanceType ?? gpuName(s, "aws"),
    "--count", "1",
    "--user-data", `file://${userDataPath}`,
    // The setup script holds the receipt key. IMDSv2 with one hop keeps containers from reading it back.
    "--metadata-options", "HttpTokens=required,HttpPutResponseHopLimit=1",
    "--block-device-mappings", JSON.stringify([{ DeviceName: "/dev/sda1", Ebs: { VolumeSize: s.diskGb + MACHINE_DISK_GB, VolumeType: "gp3", Encrypted: true, DeleteOnTermination: true } }]),
    "--instance-initiated-shutdown-behavior", "terminate",
    "--tag-specifications", `ResourceType=instance,${tags}`, `ResourceType=volume,${tags}`,
  ];
}

export const aws: CloudProvider = {
  id: "aws",
  label: "AWS",
  auth: { tool: "aws", how },
  multiGpu: false,
  plan: (s): Plan => ({ what: `aws ${runInstances(s, regionOf(s), "user-data.sh").join(" ")}`, file: "user-data.sh", body: redact(userData(s), Object.values(s.secrets)) }),
  async quote(c, s) {
    // `--dry-run` checks permissions and parameters and starts nothing. Success is reported as an error, by design.
    const region = regionOf(s, c);
    const r = await c.withFile("user-data.sh", "#!/bin/bash\n", (p) => c.exec("aws", [...runInstances(s, region, p), "--dry-run"]));
    if (r.code === 127) throw new CloudError(`AWS: aws is not installed (${how})`, null);
    if (!/DryRunOperation/.test(r.stderr + r.stdout)) throw new CloudError(`AWS would refuse this launch: ${(r.stderr || r.stdout).trim().slice(-500)}`, null);
    return { usdPerHour: null, detail: `${s.instanceType ?? gpuName(s, "aws")} in ${region}; price: https://aws.amazon.com/ec2/pricing/on-demand`, pick: { region } };
  },
  async up(c, s, q) {
    const region = q.pick!.region as string;
    const out = await c.withFile("user-data.sh", userData(s), (p) => tool(c, "AWS", "aws", runInstances(s, region, p), { how, secrets: Object.values(s.secrets) }));
    const id = (JSON.parse(out) as { Instances?: { InstanceId: string }[] }).Instances?.[0]?.InstanceId;
    if (!id) throw new Error("AWS returned no instance id; check the EC2 console");
    return { id };
  },
  async status(c, id, r) {
    const out = await tool(c, "AWS", "aws", ["ec2", "describe-instances", "--region", regionOf(r, c), "--instance-ids", id, "--query", "Reservations[0].Instances[0].State.Name", "--output", "text"], { how }).catch((e: Error) => {
      if (/InvalidInstanceID.NotFound/.test(e.message)) return "deleted";
      throw e;
    });
    return { state: out.trim(), running: out.trim() === "running" };
  },
  async down(c, id, r) {
    await tool(c, "AWS", "aws", ["ec2", "terminate-instances", "--region", regionOf(r, c), "--instance-ids", id, "--output", "json"], { how });
  },
};
