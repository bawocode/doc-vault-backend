# DocVault test server on Oracle Cloud's Always Free tier: one ARM VM (4 OCPUs, 24 GB) in a public
# subnet, open on 22 (keys only), 80 and 443. Everything else runs in Docker on the VM
# (infra/test/compose.yml), deployed by CI (.github/workflows/deploy-test.yml).

data "oci_identity_availability_domains" "ads" {
  compartment_id = var.tenancy_ocid
}

data "oci_core_images" "ubuntu_arm" {
  compartment_id           = var.compartment_ocid
  operating_system         = "Canonical Ubuntu"
  operating_system_version = "24.04"
  shape                    = "VM.Standard.A1.Flex"
  sort_by                  = "TIMECREATED"
  sort_order               = "DESC"
}

resource "oci_core_vcn" "test" {
  compartment_id = var.compartment_ocid
  cidr_blocks    = ["10.42.0.0/16"]
  display_name   = "docvault-test"
  dns_label      = "docvault"
}

resource "oci_core_internet_gateway" "test" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.test.id
  display_name   = "docvault-test"
}

resource "oci_core_route_table" "test" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.test.id
  display_name   = "docvault-test"
  route_rules {
    destination       = "0.0.0.0/0"
    network_entity_id = oci_core_internet_gateway.test.id
  }
}

resource "oci_core_security_list" "test" {
  compartment_id = var.compartment_ocid
  vcn_id         = oci_core_vcn.test.id
  display_name   = "docvault-test"

  egress_security_rules {
    destination = "0.0.0.0/0"
    protocol    = "all"
  }

  ingress_security_rules {
    source   = var.ssh_allowed_cidr
    protocol = "6"
    tcp_options {
      min = 22
      max = 22
    }
  }

  dynamic "ingress_security_rules" {
    for_each = [80, 443]
    content {
      source   = "0.0.0.0/0"
      protocol = "6"
      tcp_options {
        min = ingress_security_rules.value
        max = ingress_security_rules.value
      }
    }
  }
}

resource "oci_core_subnet" "public" {
  compartment_id    = var.compartment_ocid
  vcn_id            = oci_core_vcn.test.id
  cidr_block        = "10.42.1.0/24"
  display_name      = "docvault-test-public"
  dns_label         = "public"
  route_table_id    = oci_core_route_table.test.id
  security_list_ids = [oci_core_security_list.test.id]
}

resource "oci_core_instance" "test" {
  compartment_id      = var.compartment_ocid
  availability_domain = data.oci_identity_availability_domains.ads.availability_domains[var.availability_domain_index].name
  display_name        = "docvault-test"
  shape               = "VM.Standard.A1.Flex"

  shape_config {
    ocpus         = var.ocpus
    memory_in_gbs = var.memory_gb
  }

  source_details {
    source_type             = "image"
    source_id               = data.oci_core_images.ubuntu_arm.images[0].id
    boot_volume_size_in_gbs = var.boot_volume_gb
  }

  create_vnic_details {
    subnet_id        = oci_core_subnet.public.id
    assign_public_ip = true
    hostname_label   = "docvault-test"
  }

  metadata = {
    ssh_authorized_keys = var.admin_ssh_public_key
    user_data = base64encode(templatefile("${path.module}/cloud-init.yaml", {
      deploy_ssh_public_key = var.deploy_ssh_public_key
    }))
  }

  # A newer Ubuntu image must not replace (and wipe) the running server.
  lifecycle {
    ignore_changes = [source_details[0].source_id, metadata["user_data"]]
  }
}
