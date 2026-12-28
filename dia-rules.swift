import AppKit
import ApplicationServices

// Read only the numbered table in the focused Dia rules page. Never use the pasteboard.
func get(_ el: AXUIElement, _ key: String) -> AnyObject? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, key as CFString, &value) == .success else { return nil }
    return value
}
func children(_ el: AXUIElement) -> [AXUIElement] {
    get(el, "AXChildren") as? [AXUIElement] ?? []
}
func role(_ el: AXUIElement) -> String { get(el, "AXRole") as? String ?? "" }
let name = CommandLine.arguments[1]
func matches(_ el: AXUIElement) -> Bool {
    guard role(el) == "AXWebArea", let url = get(el, "AXURL") as? URL,
          url.scheme == "https", url.host == "www.reddit.com", url.port == nil else { return false }
    return ["/mod/\(name)/rules", "/r/\(name)/about/rules"].contains(url.path.lowercased())
}
func table(_ el: AXUIElement, _ depth: Int = 0) -> AXUIElement? {
    guard depth < 12, role(el) == "AXGroup" || matches(el) else { return nil }
    let items = children(el)
    for (i, item) in items.enumerated() where role(item) == "AXHeading" {
        if get(item, "AXTitle") as? String == "Community Rules", i+1 < items.count,
           get(items[i+1], "AXSubrole") as? String == "AXLandmarkNavigation" { return items[i+1] }
    }
    for child in items where role(child) == "AXGroup" {
        if let found = table(child, depth+1) { return found }
    }
    return nil
}
func contents(_ el: AXUIElement, _ depth: Int = 0) -> String {
    if role(el) == "AXStaticText" { return get(el, "AXValue") as? String ?? "" }
    guard depth < 12, ["AXGroup","AXLink","AXList","AXListItem"].contains(role(el)) else { return "" }
    return children(el).map { contents($0, depth+1) }.joined()
}
guard AXIsProcessTrusted(), let dia = NSRunningApplication.runningApplications(withBundleIdentifier:"company.thebrowser.dia").first else { exit(2) }
let app = AXUIElementCreateApplication(dia.processIdentifier)
AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)
func page() -> AXUIElement? {
    guard let window = get(app,"AXFocusedWindow"), CFGetTypeID(window) == AXUIElementGetTypeID() else { return nil }
    let areas = children(window as! AXUIElement).filter { role($0) == "AXScrollArea" }.flatMap(children).filter(matches)
    return areas.count == 1 ? areas[0] : nil
}
for _ in 0..<12 {
    if let area = page(), let rules = table(area) {
        let rows = children(rules)
        guard rows.count == 3, !children(rows[2]).isEmpty, contents(rows[0]) == "NAME", contents(rows[1]) == "CREATED" else { exit(3) }
        var lines = [String]()
        for row in children(rows[2]) {
            let cells = children(row).map { contents($0).trimmingCharacters(in:.whitespacesAndNewlines) }
            guard cells.count >= 3, cells[0] == String(lines.count+1), !cells[1].isEmpty else { exit(3) }
            lines.append(cells[0] + ". " + cells[1] + "\n" + cells.dropFirst(2).dropLast().joined(separator:"\n"))
        }
        guard let active = page(), CFEqual(active,area), matches(area) else { exit(3) }
        print(lines.joined(separator:"\n\n"))
        exit(0)
    }
    Thread.sleep(forTimeInterval:0.25)
}
exit(3)
