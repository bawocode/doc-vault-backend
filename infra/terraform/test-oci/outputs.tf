output "public_ip" {
  value = oci_core_instance.test.public_ip
}

output "api_url" {
  description = "The API address the test app uses (sslip.io maps the name to the IP; HTTPS by Caddy)"
  value       = "https://api.${replace(oci_core_instance.test.public_ip, ".", "-")}.sslip.io"
}

output "ssh" {
  value = "ssh ubuntu@${oci_core_instance.test.public_ip}"
}

output "github_secrets" {
  description = "Set these in GitHub → Settings → Secrets and variables → Actions"
  value       = "TEST_HOST=${oci_core_instance.test.public_ip}  (plus TEST_SSH_KEY and TEST_SSH_KNOWN_HOSTS, see docs/test-environment.md)"
}
