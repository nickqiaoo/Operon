import Capacitor
import CryptoKit
import Foundation
import Network

/// DNS-SD finds a candidate. Only the QR or a sealed reply from the paired
/// computer authenticates it. Never change the WebView's server trust settings.
@objc(LocalNetworkPlugin)
public final class LocalNetworkPlugin: CAPPlugin, CAPBridgedPlugin, NetServiceDelegate {
    public let identifier = "LocalNetworkPlugin"
    public let jsName = "LocalNetwork"
    public let pluginMethods: [CAPPluginMethod] = ["discover", "request", "openSocket", "send", "cancel"].map {
        CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise)
    }

    private let monitor = NWPathMonitor()
    private var lastPath: NWPath?
    private var lookups: [NetService: CAPPluginCall] = [:]
    private var sessions: [String: URLSession] = [:]
    private var tasks: [String: URLSessionTask] = [:]

    public override func load() {
        monitor.pathUpdateHandler = { [weak self] path in
            guard let self else { return }
            defer { self.lastPath = path }
            if let previous = self.lastPath, previous != path {
                self.notifyListeners("networkChange", data: [:])
            }
        }
        monitor.start(queue: .main)
    }

    deinit {
        monitor.cancel()
        for service in lookups.keys { service.stop() }
        for session in sessions.values { session.invalidateAndCancel() }
    }

    @objc func discover(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let name = call.getString("name"), name.range(of: "^Operon-[a-f0-9]{24}$", options: .regularExpression) != nil,
                  Self.hasLocalInterface() else {
                return call.reject("No local network")
            }
            // Resolve only this paired machine's instance, never enumerate other devices.
            let service = NetService(domain: "local.", type: "_operon._tcp.", name: name)
            self.lookups[service] = call
            service.delegate = self
            service.resolve(withTimeout: 1.5)
        }
    }

    public func netServiceDidResolveAddress(_ sender: NetService) {
        guard let call = lookups.removeValue(forKey: sender) else { return }
        defer { sender.stop() }
        guard let txt = sender.txtRecordData(), let value = NetService.dictionary(fromTXTRecord: txt)["pin"],
              let pin = String(data: value, encoding: .utf8) else {
            return call.reject("Local certificate unavailable")
        }
        for entry in sender.addresses ?? [] {
            let ip = entry.withUnsafeBytes { bytes -> String? in
                guard bytes.count >= MemoryLayout<sockaddr_in>.size else { return nil }
                var address = bytes.loadUnaligned(as: sockaddr_in.self)
                guard address.sin_family == AF_INET else { return nil }
                var buffer = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
                guard inet_ntop(AF_INET, &address.sin_addr, &buffer, socklen_t(INET_ADDRSTRLEN)) != nil else { return nil }
                return String(cString: buffer)
            }
            if let ip, Self.localAddress(ip) {
                call.resolve(["host": ip, "port": sender.port, "pin": pin])
                return
            }
        }
        call.reject("No local IPv4 address")
    }

    public func netService(_ sender: NetService, didNotResolve errorDict: [String: NSNumber]) {
        lookups.removeValue(forKey: sender)?.reject("Local computer unavailable")
        sender.stop()
    }

    // The default route can be cellular while Wi-Fi still reaches the computer.
    // Only consider directly connected Wi-Fi or Ethernet subnets, never a VPN route.
    private static func hasLocalInterface(for target: in_addr? = nil) -> Bool {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return false }
        defer { freeifaddrs(first) }
        var cursor = list
        while let item = cursor?.pointee {
            cursor = item.ifa_next
            guard String(cString: item.ifa_name).hasPrefix("en"), item.ifa_flags & UInt32(IFF_UP) != 0,
                  let address = item.ifa_addr, address.pointee.sa_family == AF_INET,
                  let mask = item.ifa_netmask else { continue }
            guard let target else { return true }
            let ip = UnsafeRawPointer(address).loadUnaligned(as: sockaddr_in.self).sin_addr.s_addr
            let bits = UnsafeRawPointer(mask).loadUnaligned(as: sockaddr_in.self).sin_addr.s_addr
            if bits != 0 && (ip & bits) == (target.s_addr & bits) { return true }
        }
        return false
    }

    private static func localAddress(_ host: String) -> Bool {
        var address = in_addr()
        guard inet_pton(AF_INET, host, &address) == 1 else { return false }
        let ip = UInt32(bigEndian: address.s_addr)
        let isPrivate = ip >> 24 == 10 || ip >> 20 == 0xac1 || ip >> 16 == 0xc0a8
        return isPrivate && hasLocalInterface(for: address)
    }

    @objc func request(_ call: CAPPluginCall) { start(call, socket: false) }
    @objc func openSocket(_ call: CAPPluginCall) { start(call, socket: true) }

    private func start(_ call: CAPPluginCall, socket: Bool) {
        DispatchQueue.main.async {
            guard let id = call.getString("id"), self.tasks[id] == nil,
                  let host = call.getString("host"), Self.localAddress(host),
                  let port = call.getInt("port"), (1024...65535).contains(port),
                  let pin = call.getString("pin"), pin.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil,
                  let path = call.getString("path"),
                  let url = URL(string: "\(socket ? "wss" : "https")://\(host):\(port)\(path)"),
                  url.host == host, url.port == port, path.hasPrefix("/"),
                  socket ? url.path == "/api/terminal/ws" : (url.path.hasPrefix("/api/") || url.path == "/direct/ping")
            else { return call.reject("Invalid local endpoint") }

            let key = "\(host):\(port)/\(pin)"
            let session: URLSession
            if let existing = self.sessions[key] {
                session = existing
            } else {
                let config = URLSessionConfiguration.ephemeral
                config.allowsCellularAccess = false
                config.connectionProxyDictionary = [:]
                config.httpCookieStorage = nil
                config.urlCredentialStorage = nil
                config.urlCache = nil
                config.httpMaximumConnectionsPerHost = 24
                config.timeoutIntervalForRequest = 120
                config.tlsMinimumSupportedProtocolVersion = .TLSv12
                let delegate = PinnedSession(host: host, pin: pin, owner: self)
                session = URLSession(configuration: config, delegate: delegate, delegateQueue: .main)
                if self.sessions.count >= 8, let first = self.sessions.keys.first {
                    self.sessions.removeValue(forKey: first)?.finishTasksAndInvalidate()
                }
                self.sessions[key] = session
            }

            let task: URLSessionTask
            if socket {
                task = session.webSocketTask(with: url)
            } else {
                var request = URLRequest(url: url)
                request.httpMethod = call.getString("method") ?? "GET"
                for (key, value) in call.getObject("headers") ?? [:] {
                    if let value = value as? String, key.hasPrefix("x-operon-") || ["content-type", "accept", "last-event-id"].contains(key) {
                        request.setValue(value, forHTTPHeaderField: key)
                    }
                }
                request.httpBody = call.getString("body")?.data(using: .utf8)
                task = session.dataTask(with: request)
            }
            task.taskDescription = id
            self.tasks[id] = task
            task.resume()
            call.resolve()
        }
    }

    @objc func send(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let id = call.getString("id"), let task = self.tasks[id] as? URLSessionWebSocketTask,
                  let data = call.getString("data") else { return call.reject("Terminal is closed") }
            task.send(.string(data)) { error in
                if let error { call.reject(error.localizedDescription) } else { call.resolve() }
            }
        }
    }

    @objc func cancel(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            if let id = call.getString("id") { self.tasks.removeValue(forKey: id)?.cancel() }
            call.resolve()
        }
    }

    fileprivate func emit(_ task: URLSessionTask, _ kind: String, _ fields: JSObject = [:]) {
        guard let id = task.taskDescription, tasks[id] === task else { return }
        if kind == "end" || kind == "error" { tasks.removeValue(forKey: id) }
        var packet = fields
        packet["id"] = id
        packet["kind"] = kind
        notifyListeners("packet", data: packet)
    }
}

/// Session pools never mix pins, even when DHCP reassigns an address.
private final class PinnedSession: NSObject, URLSessionDataDelegate, URLSessionWebSocketDelegate, @unchecked Sendable {
    private let host: String
    private let pin: String
    private weak var owner: LocalNetworkPlugin?

    init(host: String, pin: String, owner: LocalNetworkPlugin) {
        self.host = host
        self.pin = pin
        self.owner = owner
    }

    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        let space = challenge.protectionSpace
        guard space.authenticationMethod == NSURLAuthenticationMethodServerTrust, space.host == host,
              let trust = space.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first,
              SHA256.hash(data: SecCertificateCopyData(leaf) as Data).map({ String(format: "%02x", $0) }).joined() == pin
        else { return completionHandler(.cancelAuthenticationChallenge, nil) }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let http = response as? HTTPURLResponse else { return completionHandler(.cancel) }
        var headers: JSObject = [:]
        for (k, v) in http.allHeaderFields { headers[String(describing: k)] = String(describing: v) }
        owner?.emit(dataTask, "headers", ["status": http.statusCode, "headers": headers])
        completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        owner?.emit(dataTask, "data", ["data": data.base64EncodedString()])
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if let error { owner?.emit(task, "error", ["message": error.localizedDescription]) }
        else { owner?.emit(task, "end") }
    }

    func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask, didOpenWithProtocol protocolName: String?) {
        owner?.emit(webSocketTask, "open")
        receive(webSocketTask)
    }

    private func receive(_ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            DispatchQueue.main.async {
                guard let self else { return }
                if case .success(.string(let text)) = result {
                    self.owner?.emit(task, "message", ["data": text])
                    self.receive(task)
                } else {
                    self.owner?.emit(task, "error", ["message": "Terminal connection closed"])
                    task.cancel()
                }
            }
        }
    }
}
