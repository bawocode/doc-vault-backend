# Values come from your Oracle Cloud API key (Profile → API keys → Add API key) and go in
# terraform.tfvars (gitignored). See docs/test-environment.md.
variable "tenancy_ocid" { type = string }
variable "user_ocid" { type = string }
variable "fingerprint" { type = string }
variable "private_key_path" {
  type        = string
  description = "Path to your Oracle API private key (.pem) on your machine"
}
variable "region" {
  type        = string
  description = "Your home region, e.g. uk-london-1 (Always Free resources must be in the home region)"
}
variable "compartment_ocid" {
  type        = string
  description = "Compartment for the test resources (the tenancy OCID uses the root compartment)"
}
variable "admin_ssh_public_key" {
  type        = string
  description = "Your SSH public key, for logging in as ubuntu"
}
variable "deploy_ssh_public_key" {
  type        = string
  description = "The CI deploy key's public half (its private half goes in GitHub secrets)"
}
variable "ssh_allowed_cidr" {
  type        = string
  default     = "0.0.0.0/0"
  description = "Who may reach SSH. GitHub-hosted runners have changing IPs; keys only, no passwords."
}
variable "availability_domain_index" {
  type        = number
  default     = 0
  description = "Try 1 or 2 if Oracle reports 'Out of host capacity' for the free ARM shape"
}
variable "ocpus" {
  type    = number
  default = 4 # the whole Always Free ARM allowance: 4 OCPUs …
}
variable "memory_gb" {
  type    = number
  default = 24 # … and 24 GB
}
variable "boot_volume_gb" {
  type    = number
  default = 200 # Always Free includes 200 GB of block storage in total
}
