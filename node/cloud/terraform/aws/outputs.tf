output "instances" {
  description = "Node name to EC2 instance id."
  value       = { for k, i in aws_instance.node : k => i.id }
}
