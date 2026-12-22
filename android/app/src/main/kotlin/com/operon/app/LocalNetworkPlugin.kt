package com.operon.app

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Base64
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.Proxy
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

// Keep the WebView's trust store and mixed-content policy untouched. Discovery is
// only a hint. JS checks the certificate against an authenticated E2EE response.
@CapacitorPlugin(name = "LocalNetwork")
class LocalNetworkPlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private val connectivity by lazy { context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager }
    private val nsd by lazy { context.getSystemService(Context.NSD_SERVICE) as NsdManager }
    private val calls = ConcurrentHashMap<String, Call>()
    private val sockets = ConcurrentHashMap<String, WebSocket>()
    private val networks = ConcurrentHashMap<Network, LinkProperties>()
    private val clients = android.util.LruCache<String, OkHttpClient>(8)

    private val changes = object : ConnectivityManager.NetworkCallback() {
        override fun onLinkPropertiesChanged(network: Network, properties: LinkProperties) {
            val previous = networks.put(network, properties)
            if (previous?.linkAddresses != properties.linkAddresses) notifyListeners("networkChange", JSObject())
        }

        override fun onLost(network: Network) {
            networks.remove(network)
            notifyListeners("networkChange", JSObject())
        }
    }

    override fun load() {
        val networkRequest = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
            .addCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)
            .build()
        connectivity.registerNetworkCallback(networkRequest, changes)
    }

    override fun handleOnDestroy() {
        connectivity.unregisterNetworkCallback(changes)
        calls.values.forEach { it.cancel() }
        sockets.values.forEach { it.cancel() }
        clients.evictAll()
    }

    private fun localNetwork(ip: InetAddress): Network? {
        if (ip !is Inet4Address || !ip.isSiteLocalAddress) return null
        return networks.entries.firstOrNull { (_, link) ->
            link.routes.any { route ->
                !route.isDefaultRoute && route.gateway?.isAnyLocalAddress != false && route.matches(ip)
            }
        }?.key
    }

    @Suppress("DEPRECATION")
    @PluginMethod
    fun discover(call: PluginCall) {
        val name = call.getString("name")
        if (name == null || !name.matches(Regex("Operon-[a-f0-9]{24}")) || networks.isEmpty()) {
            return call.reject("No local network")
        }
        val listener = object : NsdManager.DiscoveryListener, NsdManager.ResolveListener {
            private val done = java.util.concurrent.atomic.AtomicBoolean(false)
            private val resolving = java.util.concurrent.atomic.AtomicBoolean(false)

            fun finish(endpoint: JSObject? = null) {
                if (!done.compareAndSet(false, true)) return
                runCatching { nsd.stopServiceDiscovery(this) }
                if (endpoint == null) call.reject("Local computer unavailable") else call.resolve(endpoint)
            }

            override fun onDiscoveryStarted(type: String) {}
            override fun onDiscoveryStopped(type: String) {}
            override fun onStartDiscoveryFailed(type: String, code: Int) = finish()
            override fun onStopDiscoveryFailed(type: String, code: Int) = finish()
            override fun onServiceLost(service: NsdServiceInfo) {}

            override fun onServiceFound(service: NsdServiceInfo) {
                if (done.get() || service.serviceName != name || !resolving.compareAndSet(false, true)) return
                runCatching { nsd.resolveService(service, this) }.onFailure { finish() }
            }

            override fun onResolveFailed(service: NsdServiceInfo, code: Int) = finish()

            override fun onServiceResolved(service: NsdServiceInfo) {
                val addresses = if (Build.VERSION.SDK_INT >= 34) service.hostAddresses else listOfNotNull(service.host)
                val ip = addresses.firstOrNull { localNetwork(it) != null } ?: return finish()
                val pin = service.attributes["pin"]?.toString(Charsets.UTF_8) ?: return finish()
                finish(JSObject().apply {
                    put("host", ip.hostAddress)
                    put("port", service.port)
                    put("pin", pin)
                })
            }
        }
        runCatching { nsd.discoverServices("_operon._tcp.", NsdManager.PROTOCOL_DNS_SD, listener) }
            .onFailure { listener.finish() }
        main.postDelayed({ listener.finish() }, 1500)
    }

    private class Pin(private val fingerprint: String) : X509TrustManager {
        override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
        override fun checkClientTrusted(chain: Array<X509Certificate>, type: String) {
            throw CertificateException("Unsupported client certificate")
        }
        override fun checkServerTrusted(chain: Array<X509Certificate>, type: String) {
            val leaf = chain.firstOrNull() ?: throw CertificateException("Missing server certificate")
            val digest = MessageDigest.getInstance("SHA-256").digest(leaf.encoded)
            if (digest.joinToString("") { "%02x".format(it) } != fingerprint) {
                throw CertificateException("Local certificate mismatch")
            }
            leaf.checkValidity()
        }
    }

    private fun client(network: Network, host: String, pin: String): OkHttpClient {
        val key = "$network/$host/$pin"
        clients.get(key)?.let { return it }
        val trust = Pin(pin)
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
        return OkHttpClient.Builder()
            .socketFactory(network.socketFactory)
            .sslSocketFactory(tls.socketFactory, trust)
            .hostnameVerifier { requested, _ -> requested == host }
            .proxy(Proxy.NO_PROXY)
            .retryOnConnectionFailure(false)
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(4, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .dispatcher(okhttp3.Dispatcher().apply { maxRequestsPerHost = 24 })
            .build().also { clients.put(key, it) }
    }

    @PluginMethod fun request(call: PluginCall) = start(call, false)
    @PluginMethod fun openSocket(call: PluginCall) = start(call, true)

    private fun start(call: PluginCall, socket: Boolean) {
        val id = call.getString("id") ?: return call.reject("Missing id")
        val host = call.getString("host") ?: return call.reject("Missing host")
        val port = call.getInt("port") ?: return call.reject("Missing port")
        val pin = call.getString("pin") ?: return call.reject("Missing pin")
        val path = call.getString("path") ?: return call.reject("Missing path")
        try {
            require(host.matches(Regex("[0-9]{1,3}(\\.[0-9]{1,3}){3}")) && port in 1024..65535 && pin.matches(Regex("[a-f0-9]{64}")))
            val address = InetAddress.getByName(host)
            require(address.hostAddress == host)
            val network = localNetwork(address) ?: return call.reject("No route on the local network")
            val endpoint = Request.Builder().url("https://$host:$port$path")
            require(if (socket) path.startsWith("/api/terminal/ws?") else path.startsWith("/api/") || path == "/direct/ping")
            val client = client(network, host, pin)
            if (socket) {
                sockets[id] = client.newWebSocket(endpoint.build(), terminal(id))
            } else {
                val headers = call.getObject("headers") ?: JSObject()
                for (key in headers.keys()) {
                    if (key.startsWith("x-operon-") || key in listOf("content-type", "accept", "last-event-id")) {
                        headers.getString(key)?.let { endpoint.header(key, it) }
                    }
                }
                val method = call.getString("method") ?: "GET"
                val request = endpoint.method(method, call.getString("body")?.toRequestBody()).build()
                val active = client.newCall(request)
                calls[id] = active
                active.enqueue(stream(id))
            }
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not open local connection", e)
        }
    }

    private fun emit(id: String, kind: String, fields: JSObject = JSObject()) {
        fields.put("id", id)
        fields.put("kind", kind)
        notifyListeners("packet", fields)
    }

    private fun stream(id: String) = object : Callback {
        override fun onFailure(call: Call, e: IOException) {
            if (calls.remove(id) != null) emit(id, "error", JSObject().apply { put("message", "Local connection failed") })
        }
        override fun onResponse(call: Call, response: Response) {
            try {
                response.use { result ->
                    emit(id, "headers", JSObject().apply {
                        put("status", result.code)
                        put("headers", JSObject().apply { for ((name, value) in result.headers) put(name, value) })
                    })
                    val stream = result.body?.byteStream()
                    val buffer = ByteArray(64 * 1024)
                    while (stream != null && !call.isCanceled()) {
                        val length = stream.read(buffer)
                        if (length < 0) break
                        emit(id, "data", JSObject().apply {
                            put("data", Base64.encodeToString(buffer, 0, length, Base64.NO_WRAP))
                        })
                    }
                    if (calls.remove(id) != null) emit(id, "end")
                }
            } catch (e: IOException) {
                onFailure(call, e)
            }
        }
    }

    private fun terminal(id: String) = object : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) = emit(id, "open")
        override fun onMessage(webSocket: WebSocket, text: String) = emit(id, "message", JSObject().apply { put("data", text) })
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            webSocket.close(1000, null)
        }
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            sockets.remove(id)
            emit(id, "end")
        }
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            sockets.remove(id)
            emit(id, "error", JSObject().apply { put("message", "Local terminal connection failed") })
        }
    }

    @PluginMethod
    fun send(call: PluginCall) {
        val socket = sockets[call.getString("id") ?: ""] ?: return call.reject("Terminal is closed")
        val data = call.getString("data") ?: return call.reject("Missing data")
        if (socket.send(data)) call.resolve() else call.reject("Terminal is closed")
    }

    @PluginMethod
    fun cancel(call: PluginCall) {
        val id = call.getString("id") ?: return call.reject("Missing id")
        calls.remove(id)?.cancel()
        sockets.remove(id)?.cancel()
        call.resolve()
    }
}
