# DocVault developer entry points. Requires Docker, Node 24 (nvm use), pnpm (corepack), uv.
SHELL := /bin/bash
COMPOSE := docker compose -f infra/docker-compose.yml

.PHONY: up down reset ps logs validate-schema test

up:            ## Start local infrastructure and create the bucket
	$(COMPOSE) up -d --wait
	$(COMPOSE) run --rm storage-init

down:          ## Stop infrastructure (keeps data)
	$(COMPOSE) down

reset:         ## Stop infrastructure and DELETE local data volumes
	$(COMPOSE) down -v

ps:
	$(COMPOSE) ps

logs:
	$(COMPOSE) logs -f --tail=100

validate-schema: ## Apply the draft schema to a throwaway DB and run assertions
	docs/database/validate.sh

test:          ## All automated tests that don't need a device
	pnpm test
	cd apps/worker && uv run pytest -q
