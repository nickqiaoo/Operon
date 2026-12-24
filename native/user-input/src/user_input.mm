// operon user-input native addon.
//
// Notices the person at the machine using an app that an agent is working in, so
// that the agent can make way (packages/computer-use/UserInputMonitor.ts).
//
// A listen-only event tap sees every click, key press and scroll together with the
// process that made it and the process it goes to. Input from the cua-driver daemon
// is the agent's own and is skipped. For the rest it keeps one time per target app
// and nothing else: which key, which text and where are never read, except to tell
// Escape, which stops the agent.
//
// The tap runs on a thread of its own. macOS switches off a tap that answers late,
// and Electron's main thread can be busy for longer than that.

#include <node_api.h>

#import <ApplicationServices/ApplicationServices.h>

#include <condition_variable>
#include <mutex>
#include <thread>
#include <unistd.h>
#include <unordered_map>

namespace {

constexpr int64_t kEscapeKeyCode = 53;
// More apps than anybody uses in a turn; a bound for a process that lives for weeks.
constexpr size_t kMaxApps = 256;

std::mutex mutex;
std::condition_variable started;
std::unordered_map<pid_t, double> lastInput;
std::unordered_map<pid_t, double> lastEscape;
pid_t ignoredPid = 0;

std::thread listener;
CFRunLoopRef runLoop = nullptr;
CFMachPortRef tap = nullptr;
enum class State { stopped, starting, running, refused };
State state = State::stopped;

double NowMs() {
  return (CFAbsoluteTimeGetCurrent() + kCFAbsoluteTimeIntervalSince1970) * 1000.0;
}

void Record(std::unordered_map<pid_t, double> &times, pid_t pid) {
  if (times.size() >= kMaxApps && times.find(pid) == times.end()) times.clear();
  times[pid] = NowMs();
}

CGEventRef OnEvent(CGEventTapProxy, CGEventType type, CGEventRef event, void *) {
  if (type == kCGEventTapDisabledByTimeout || type == kCGEventTapDisabledByUserInput) {
    std::lock_guard<std::mutex> lock(mutex);
    if (tap != nullptr) CGEventTapEnable(tap, true);
    return event;
  }
  pid_t source = (pid_t)CGEventGetIntegerValueField(event, kCGEventSourceUnixProcessID);
  pid_t target = (pid_t)CGEventGetIntegerValueField(event, kCGEventTargetUnixProcessID);
  if (target <= 0 || source == getpid()) return event;
  bool escape = type == kCGEventKeyDown &&
                CGEventGetIntegerValueField(event, kCGKeyboardEventKeycode) == kEscapeKeyCode;
  std::lock_guard<std::mutex> lock(mutex);
  if (source == ignoredPid) return event;
  Record(lastInput, target);
  if (escape) Record(lastEscape, target);
  return event;
}

void Listen() {
  CGEventMask mask = CGEventMaskBit(kCGEventLeftMouseDown) | CGEventMaskBit(kCGEventRightMouseDown) |
                     CGEventMaskBit(kCGEventOtherMouseDown) | CGEventMaskBit(kCGEventLeftMouseDragged) |
                     CGEventMaskBit(kCGEventScrollWheel) | CGEventMaskBit(kCGEventKeyDown);
  // The annotated tap is the one placed late enough for an event to name its target.
  CFMachPortRef port = CGEventTapCreate(kCGAnnotatedSessionEventTap, kCGTailAppendEventTap,
                                        kCGEventTapOptionListenOnly, mask, OnEvent, nullptr);
  if (port == nullptr) {
    std::lock_guard<std::mutex> lock(mutex);
    state = State::refused;
    started.notify_all();
    return;
  }
  CFRunLoopSourceRef source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0);
  CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
  {
    std::lock_guard<std::mutex> lock(mutex);
    tap = port;
    runLoop = (CFRunLoopRef)CFRetain(CFRunLoopGetCurrent());
    state = State::running;
    started.notify_all();
  }
  CFRunLoopRun();
  CGEventTapEnable(port, false);
  CFMachPortInvalidate(port);
  CFRelease(source);
  CFRelease(port);
}

void StopListening() {
  CFRunLoopRef loop = nullptr;
  {
    std::lock_guard<std::mutex> lock(mutex);
    loop = runLoop;
    runLoop = nullptr;
    tap = nullptr;
  }
  if (loop != nullptr) {
    // From inside the loop: a stop that arrives before CFRunLoopRun has begun
    // would otherwise be lost, and the join below would wait forever.
    CFRunLoopPerformBlock(loop, kCFRunLoopCommonModes, ^{ CFRunLoopStop(CFRunLoopGetCurrent()); });
    CFRunLoopWakeUp(loop);
  }
  if (listener.joinable()) listener.join();
  if (loop != nullptr) CFRelease(loop);
  std::lock_guard<std::mutex> lock(mutex);
  state = State::stopped;
  lastInput.clear();
  lastEscape.clear();
}

/// start(ignoredPid) -> whether it is listening.
napi_value Start(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t pid = 0;
  if (argc > 0) napi_get_value_int32(env, argv[0], &pid);

  bool listening = false;
  bool begin = false;
  {
    std::lock_guard<std::mutex> lock(mutex);
    ignoredPid = pid;
    listening = state == State::running;
    begin = !listening;
  }
  // Checked first because creating the tap without permission can make macOS ask
  // for one, in the middle of an agent's work.
  if (begin && CGPreflightListenEventAccess()) {
    if (listener.joinable()) listener.join();  // a refused attempt
    std::unique_lock<std::mutex> lock(mutex);
    state = State::starting;
    listener = std::thread(Listen);
    started.wait(lock, [] { return state != State::starting; });
    listening = state == State::running;
  }
  napi_value result;
  napi_get_boolean(env, listening, &result);
  return result;
}

/// stop(): also forgets what was seen.
napi_value Stop(napi_env env, napi_callback_info) {
  StopListening();
  napi_value result;
  napi_get_undefined(env, &result);
  return result;
}

/// lastInput(pid) -> milliseconds since 1970, or undefined.
napi_value LastInput(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  int32_t pid = 0;
  if (argc > 0) napi_get_value_int32(env, argv[0], &pid);

  napi_value result;
  napi_get_undefined(env, &result);
  std::lock_guard<std::mutex> lock(mutex);
  auto found = lastInput.find(pid);
  if (found != lastInput.end()) napi_create_double(env, found->second, &result);
  return result;
}

/// escapes() -> [[pid, milliseconds since 1970], ...]
napi_value Escapes(napi_env env, napi_callback_info) {
  napi_value result;
  napi_create_array(env, &result);
  std::lock_guard<std::mutex> lock(mutex);
  uint32_t index = 0;
  for (const auto &[pid, at] : lastEscape) {
    napi_value entry, value;
    napi_create_array_with_length(env, 2, &entry);
    napi_create_int32(env, pid, &value);
    napi_set_element(env, entry, 0, value);
    napi_create_double(env, at, &value);
    napi_set_element(env, entry, 1, value);
    napi_set_element(env, result, index++, entry);
  }
  return result;
}

napi_value Init(napi_env env, napi_value exports) {
  // A thread still running when its std::thread is destroyed ends the process.
  napi_add_env_cleanup_hook(env, [](void *) { StopListening(); }, nullptr);
  napi_property_descriptor properties[] = {
      {"start", nullptr, Start, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"stop", nullptr, Stop, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"lastInput", nullptr, LastInput, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"escapes", nullptr, Escapes, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}

}  // namespace

NAPI_MODULE(operon_user_input, Init)
