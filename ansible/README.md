# Ansible deployment (headless Linux server)

Deploys the monthly extractor service as a Docker Compose project under `/opt/synthetics-extractor`.
Secrets (Splunk token, Teams webhook URL) live in an **Ansible Vault** and are written to a root-only `.env` (0600) on the server.

## Prerequisites
- Control node: Ansible >= 2.15, `ansible-galaxy collection install -r requirements.yml`
- Target: SSH + sudo. Docker is installed automatically by the `docker` role (Docker CE + compose plugin from download.docker.com on Debian/Ubuntu/RHEL-family; skipped if already present). Set `synth_install_docker: false` to skip it. For servers without internet access to Docker's repo use `docker_install_method: distro` (Debian/Ubuntu, `docker.io` + `docker-compose-v2` from your mirror). Optional: `docker_users`, `docker_daemon_config`.

## Setup
```bash
cd ansible
cp inventory/hosts.example.yml inventory/hosts.yml        # set host / ansible_user
cp group_vars/synthetics/vault.example.yml group_vars/synthetics/vault.yml
$EDITOR group_vars/synthetics/vault.yml                   # vault_splunk_token, vault_teams_webhook_url
ansible-vault encrypt group_vars/synthetics/vault.yml
```
Edit `group_vars/synthetics/vars.yml` for realm, cron, TZ, tests and maintenance windows.

## Run
```bash
ansible-playbook site.yml --ask-vault-pass            # or --vault-password-file .vault_pass
ansible-playbook site.yml --ask-vault-pass --check    # dry run
ansible-playbook site.yml --ask-vault-pass --tags config   # config/env only
ansible-playbook site.yml -e synth_state=absent       # remove (data volume kept)
```
Config or `.env` changes recreate the container. The play finishes by running `cli.js check` inside the image.

## TLS inspection proxy (`UNABLE_TO_GET_ISSUER_CERT_LOCALLY`)
Containers do not use the host trust store. Provide the corporate root CA (PEM) on the control node:
```yaml
synth_ca_bundle_src: files/corp-ca.pem   # mounted at /certs/corp-ca.pem, NODE_EXTRA_CA_CERTS set
```
If the server needs an outbound proxy: `synth_https_proxy`, `synth_no_proxy` (sets `NODE_USE_ENV_PROXY=1`; needs Node >= 22.21 in the image, untested).

## Notes
- Not tested against a real server. Remove any short test cron before deploying.
- Never commit `inventory/hosts.yml`, an unencrypted `vault.yml` or vault password files (git-ignored).
