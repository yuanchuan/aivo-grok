NODE ?= node
BIN  := bin/aivo-grok

.PHONY: build test check manifest doctor install-plugin clean

build: ## Ensure the entry is executable
	@chmod +x $(BIN)
	@echo "ready: $(BIN)"

test: ## Run the unit tests
	$(NODE) --test

check: ## Syntax-check the entry
	$(NODE) --check $(BIN)

manifest: ## Print the aivo plugin manifest
	$(NODE) $(BIN) --aivo-manifest

doctor: ## Run the plugin's self-check
	$(NODE) $(BIN) doctor

install-plugin: build ## Register the plugin with aivo
	aivo plugins install ./$(BIN)

clean: ## Nothing to clean (no build artifacts)
	@echo "nothing to clean"
