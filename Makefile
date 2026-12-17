# SPDX-License-Identifier: GPL-2.0-or-later

UUID := $(shell sed -n 's/.*"uuid": *"\([^"]*\)".*/\1/p' metadata.json)
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
SOURCES := metadata.json extension.js search.js util.js stylesheet.css LICENSE
SCHEMAS := $(wildcard schemas/*.gschema.xml)

.PHONY: all install uninstall live pack test docs clean

all: schemas/gschemas.compiled

schemas/gschemas.compiled: $(SCHEMAS)
	glib-compile-schemas schemas

# Copies the extension into your extensions folder. GNOME Shell picks up a new
# extension at the next login; enable it with
#   gnome-extensions enable $(UUID)
install: schemas/gschemas.compiled
	rm -rf '$(INSTALL_DIR)'
	mkdir -p '$(INSTALL_DIR)/schemas'
	cp $(SOURCES) '$(INSTALL_DIR)/'
	cp $(SCHEMAS) schemas/gschemas.compiled '$(INSTALL_DIR)/schemas/'
	@echo "Installed to $(INSTALL_DIR)"

# Swaps the running extension for the current code without logging out.
# GNOME caches an extension's code by its folder, so this copies the
# installed extension to a fresh folder and prints a line to paste into
# Looking Glass (Alt+F2, lg) that unloads the old one and loads the copy.
# The copy is used until the next login; after that the normal install is.
# The folder must be named like the uuid, so the copy goes one level down.
LIVE_DIR := $(HOME)/.cache/quick-launcher-live/$(shell date +%Y%m%d-%H%M%S)/$(UUID)
live: install
	mkdir -p '$(LIVE_DIR)'
	cp -r '$(INSTALL_DIR)/.' '$(LIVE_DIR)/'
	@echo "Paste into Looking Glass (prints 1 when active):"
	@echo "const em = Main.extensionManager; const u = '$(UUID)'; const old = em.lookup(u); if (old) await em.unloadExtension(old); await em.loadExtension(em.createExtensionObject(u, Gio.File.new_for_path('$(LIVE_DIR)'), 2)); em.lookup(u).state"

uninstall:
	rm -rf '$(INSTALL_DIR)'

# Zip that `gnome-extensions install` takes (also the release asset).
ZIP := $(UUID).shell-extension.zip
pack: schemas/gschemas.compiled
	rm -f '$(ZIP)'
	zip -q '$(ZIP)' $(SOURCES) schemas/*.gschema.xml schemas/gschemas.compiled
	@echo "Built $(ZIP)"

# Runs the extension in a throwaway headless GNOME Shell; see tests/README.md.
test:
	tests/run-headless.sh

# Retakes the README pictures in docs/ (same headless shell, a staged desktop).
docs:
	mkdir -p docs
	DOCS=1 tests/run-headless.sh

clean:
	rm -f schemas/gschemas.compiled *.shell-extension.zip
	rm -rf tests/out
