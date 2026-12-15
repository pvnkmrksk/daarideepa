"""Finder/Dock integration for the standalone macOS application."""

import threading

from AppKit import NSApplication, NSMenu, NSMenuItem, NSWorkspace
from Foundation import NSObject, NSURL


class DashboardDelegate(NSObject):
    def applicationDidFinishLaunching_(self, notification):
        threading.Thread(target=self.server.run, daemon=True).start()
        if self.open_on_launch:
            self.openDashboard_(None)

    def applicationShouldHandleReopen_hasVisibleWindows_(self, application, visible):
        self.openDashboard_(None)
        return True

    def openDashboard_(self, sender):
        NSWorkspace.sharedWorkspace().openURL_(NSURL.URLWithString_(self.url))

    def applicationWillTerminate_(self, notification):
        self.server.close()


def run_dashboard(server, url, open_on_launch):
    """Keep AppKit responsive while Waitress serves the browser on a worker."""
    application = NSApplication.sharedApplication()
    delegate = DashboardDelegate.alloc().init()
    delegate.server = server
    delegate.url = url
    delegate.open_on_launch = open_on_launch
    application.setDelegate_(delegate)

    bar = NSMenu.alloc().init()
    item = NSMenuItem.alloc().init()
    bar.addItem_(item)
    menu = NSMenu.alloc().initWithTitle_("DaariDeepa")
    item.setSubmenu_(menu)
    menu.addItemWithTitle_action_keyEquivalent_(
        "Open Dashboard", "openDashboard:", "o"
    ).setTarget_(delegate)
    menu.addItem_(NSMenuItem.separatorItem())
    menu.addItemWithTitle_action_keyEquivalent_("Quit DaariDeepa", "terminate:", "q")
    application.setMainMenu_(bar)
    application.run()
