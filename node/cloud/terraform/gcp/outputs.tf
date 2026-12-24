output "instances" {
  description = "Node name to machine name."
  value       = { for k, i in google_compute_instance.node : k => i.name }
}
