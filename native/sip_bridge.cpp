#include <pjsua2.hpp>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cctype>
#include <iostream>
#include <memory>
#include <mutex>
#include <queue>
#include <string>
#include <thread>

using json = nlohmann::json;
using namespace pj;

namespace {
constexpr size_t FRAME_BYTES = 320;

std::string encode64(const unsigned char* data, size_t size) {
  static const char alphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  for (size_t i = 0; i < size; i += 3) {
    unsigned a = data[i], b = i + 1 < size ? data[i + 1] : 0, c = i + 2 < size ? data[i + 2] : 0;
    out += alphabet[a >> 2];
    out += alphabet[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < size ? alphabet[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < size ? alphabet[c & 63] : '=';
  }
  return out;
}

std::string decode64(const std::string& input) {
  std::string output;
  int value = 0, bits = -8;
  for (unsigned char c : input) {
    if (c == '=') break;
    int digit = c >= 'A' && c <= 'Z' ? c - 'A' : c >= 'a' && c <= 'z' ? c - 'a' + 26
      : c >= '0' && c <= '9' ? c - '0' + 52 : c == '+' ? 62 : c == '/' ? 63 : -1;
    if (digit < 0) continue;
    value = (value << 6) | digit;
    bits += 6;
    if (bits >= 0) { output += static_cast<char>((value >> bits) & 255); bits -= 8; }
  }
  return output;
}

std::string destination(std::string number) {
  number.erase(std::remove_if(number.begin(), number.end(), [](unsigned char c) {
    return !std::isdigit(c) && c != '+';
  }), number.end());
  if (number.rfind("+91", 0) == 0 && number.size() > 3) number.erase(0, 3);
  else if (!number.empty() && number[0] == '+') number.erase(0, 1);
  if (number.size() == 10 && (number[0] >= '6' && number[0] <= '9')) number = "0" + number;
  else if (number.size() == 10 && number.rfind("33", 0) == 0) number = "0" + number;
  else if (number.size() == 8 && number[0] >= '2' && number[0] <= '9') number = "033" + number;
  else if (number.size() == 12 && number.rfind("91", 0) == 0 && number[2] >= '6' && number[2] <= '9') number = "0" + number.substr(2);
  if (number.size() < 7 || number.size() > 16 || !std::all_of(number.begin(), number.end(), ::isdigit))
    throw std::runtime_error("Enter a valid phone number");
  return number;
}

struct State;

struct AudioBridge : AudioMediaPort {
  State& state;
  explicit AudioBridge(State& state);
  void onFrameReceived(MediaFrame& frame) override;
  void onFrameRequested(MediaFrame& frame) override;
};

struct JioCall : Call {
  State& state;
  JioCall(Account& account, State& state, int id = PJSUA_INVALID_ID);
  void onCallState(OnCallStateParam& param) override;
  void onCallMediaState(OnCallMediaStateParam& param) override;
  void connectMedia();
};

struct JioAccount : Account {
  State& state;
  explicit JioAccount(State& state) : state(state) {}
  void onRegState(OnRegStateParam& param) override;
  void onIncomingCall(OnIncomingCallParam& param) override;
};

struct State {
  Endpoint endpoint;
  std::unique_ptr<AudioBridge> audio;
  std::unique_ptr<JioAccount> account;
  std::unique_ptr<JioCall> call;
  std::mutex mutex;
  std::queue<json> events;
  std::queue<std::string> mic;
  json credentials;
  json callState = {{"state", "idle"}, {"remote", ""}, {"direction", ""}, {"reason", ""}, {"statusCode", 0}};
  bool registered = false;
  bool deleteCall = false;
  bool autoAnswer = false;
  std::chrono::steady_clock::time_point autoAnswerAt{};
  std::chrono::steady_clock::time_point registrationExpiresAt{};
  std::string registrationStatus = "starting";
  int registrationCode = 0;
  std::string publicIp;

  void emit(json event) {
    std::lock_guard lock(mutex);
    if (events.size() < 100) events.push(std::move(event));
  }
  void emitStatus() {
    // A live helper can still lose its binding without a final REGISTER callback.
    if (registered && registrationExpiresAt != std::chrono::steady_clock::time_point{} &&
        std::chrono::steady_clock::now() >= registrationExpiresAt) {
      registered = false;
      registrationStatus = "SIP registration expired";
      registrationCode = 0;
    }
    emit({{"type", "status"}, {"registered", registered}, {"registrationStatus", registrationStatus},
      {"registrationCode", registrationCode}, {"call", callState}});
  }
  void drain() {
    std::queue<json> pending;
    { std::lock_guard lock(mutex); std::swap(pending, events); }
    while (!pending.empty()) { std::cout << pending.front().dump() << std::endl; pending.pop(); }
  }
  void start(const json& init);
  void configureCodecs();
  void registerAccount();
  void dial(const std::string& number);
  void answer();
  void hangup();
  void command(const json& command);
};

AudioBridge::AudioBridge(State& state) : state(state) {
  MediaFormatAudio format;
  format.type = PJMEDIA_TYPE_AUDIO;
  format.clockRate = 8000;
  format.channelCount = 1;
  format.bitsPerSample = 16;
  format.frameTimeUsec = 20000;
  createPort("browser-pcm", format);
}

void AudioBridge::onFrameReceived(MediaFrame& frame) {
  if (!frame.buf.empty()) state.emit({{"type", "audio"}, {"pcm", encode64(frame.buf.data(), frame.buf.size())}});
}

void AudioBridge::onFrameRequested(MediaFrame& frame) {
  std::string pcm(FRAME_BYTES, '\0');
  { std::lock_guard lock(state.mutex);
    if (!state.mic.empty()) { pcm = std::move(state.mic.front()); state.mic.pop(); }
  }
  frame.type = PJMEDIA_FRAME_TYPE_AUDIO;
  frame.buf.assign(pcm.begin(), pcm.end());
  frame.size = frame.buf.size();
}

JioCall::JioCall(Account& account, State& state, int id) : Call(account, id), state(state) {}

void JioCall::connectMedia() {
  if (state.call.get() != this) return;
  try {
    // PJSIP can replace early media at answer and reuse its conference port ID.
    // Reconnect both directions even when the port ID hasn't changed.
    auto media = getAudioMedia(-1);
    media.startTransmit(*state.audio);
    state.audio->startTransmit(media);
  } catch (const Error&) { /* Media can become available after the state callback. */ }
}

void JioCall::onCallState(OnCallStateParam&) {
  if (state.call.get() != this) return;
  try {
    auto info = getInfo();
    state.callState["state"] = info.state == PJSIP_INV_STATE_CONFIRMED ? "active"
      : state.callState.value("direction", "") == "incoming" ? "ringing" : info.stateText;
    state.callState["remote"] = info.remoteUri;
    state.callState["reason"] = info.lastReason;
    state.callState["statusCode"] = info.lastStatusCode;
    if (info.state == PJSIP_INV_STATE_DISCONNECTED) {
      state.callState["state"] = "idle";
      state.deleteCall = true;
      state.autoAnswerAt = {};
      std::lock_guard lock(state.mutex);
      state.mic = {};
    } else if (info.state == PJSIP_INV_STATE_CONFIRMED) connectMedia();
    state.emitStatus();
  } catch (const Error& error) { state.emit({{"type", "error"}, {"message", error.reason}}); }
}

void JioCall::onCallMediaState(OnCallMediaStateParam&) { connectMedia(); }

void JioAccount::onRegState(OnRegStateParam& param) {
  try {
    state.registered = getInfo().regIsActive;
    state.registrationExpiresAt = {};
    if (state.registered && param.expiration > 0 && param.expiration != PJSIP_EXPIRES_NOT_SPECIFIED)
      state.registrationExpiresAt = std::chrono::steady_clock::now() + std::chrono::seconds(param.expiration);
    state.registrationCode = param.code;
    state.registrationStatus = std::to_string(param.code) + " " + param.reason;
    state.emitStatus();
  } catch (const Error& error) { state.emit({{"type", "error"}, {"message", error.reason}}); }
}

void JioAccount::onIncomingCall(OnIncomingCallParam& param) {
  if (state.call) {
    // The previous call object may still be waiting for cleanup.
    pjsua_call_answer(param.callId, PJSIP_SC_BUSY_HERE, nullptr, nullptr);
    return;
  }
  state.call = std::make_unique<JioCall>(*this, state, param.callId);
  state.callState = {{"state", "ringing"}, {"remote", state.call->getInfo().remoteUri}, {"direction", "incoming"}, {"reason", ""}, {"statusCode", 0}};
  CallOpParam response;
  response.statusCode = PJSIP_SC_RINGING;
  state.call->answer(response);
  if (state.autoAnswer) state.autoAnswerAt = std::chrono::steady_clock::now() + std::chrono::seconds(1);
  state.emitStatus();
}

void State::start(const json& init) {
  credentials = init.at("account");
  publicIp = init.at("publicIp").get<std::string>();
  autoAnswer = init.value("autoAnswer", false);
  endpoint.libCreate();
  EpConfig config;
  config.logConfig.level = 0;
  config.logConfig.consoleLevel = 0;
  config.uaConfig.userAgent = "JUICEJFV-1.3.32";
  config.uaConfig.maxCalls = 1;
  config.uaConfig.threadCnt = 0;
  config.medConfig.clockRate = 8000;
  config.medConfig.sndClockRate = 8000;
  config.medConfig.channelCount = 1;
  config.medConfig.noVad = true;
  config.medConfig.ecTailLen = 0;
  endpoint.libInit(config);
  TransportConfig transport;
  transport.port = 0;
  transport.tlsConfig.verifyServer = false;
  transport.tlsConfig.verifyClient = false;
  endpoint.transportCreate(PJSIP_TRANSPORT_TLS, transport);
  endpoint.libStart();
  endpoint.audDevManager().setNullDev();
  audio = std::make_unique<AudioBridge>(*this);
  configureCodecs();
  registerAccount();
  emitStatus();
}

void State::configureCodecs() {
  bool found = false;
  for (const auto& codec : endpoint.codecEnum2()) {
    auto name = codec.codecId;
    auto upper = name;
    std::transform(upper.begin(), upper.end(), upper.begin(), [](unsigned char c) { return std::toupper(c); });
    unsigned priority = 0;
    if (upper.find("AMR-WB") != std::string::npos) { priority = 255; found = true; }
    else if (upper.find("AMR") != std::string::npos) { priority = 250; found = true; }
    else if (upper.find("PCMA") != std::string::npos || upper.find("PCMU") != std::string::npos) priority = 50;
    endpoint.codecSetPriority(name, priority);
    if (upper.find("AMR") == std::string::npos) continue;
    try {
      auto param = endpoint.codecGetParam(name);
      param.setting.vad = false;
      param.setting.cng = false;
      if (upper.find("AMR-WB") == std::string::npos) {
        param.info.avgBps = 12200;
        param.info.maxBps = 12200;
      }
      for (const auto& pair : {std::pair<std::string, std::string>{"octet-align", "1"}, {"mode-set", "0,1,2,3,4,5,6,7"}}) {
        CodecFmtp item;
        item.name = pair.first; item.val = pair.second;
        param.setting.encFmtp.push_back(item);
        param.setting.decFmtp.push_back(item);
      }
      endpoint.codecSetParam(name, param);
    } catch (const Error&) { /* Keep the default AMR profile when a codec rejects a parameter. */ }
  }
  if (!found) throw std::runtime_error("PJSIP build has no AMR codecs");
}

void State::registerAccount() {
  AccountConfig cfg;
  const auto username = credentials.at("username").get<std::string>();
  auto domain = credentials.value("homeDomain", "");
  if (domain.empty()) domain = credentials.value("realm", "");
  if (domain.empty() && username.find('@') != std::string::npos) domain = username.substr(username.find('@') + 1);
  const auto idUri = "<sip:" + (username[0] == '+' ? username : "+" + username) + ">";
  cfg.idUri = idUri;
  cfg.regConfig.registrarUri = "sip:" + domain + ";transport=tls";
  cfg.regConfig.timeoutSec = 300;
  cfg.regConfig.registerOnAdd = true;
  cfg.regConfig.firstRetryIntervalSec = 10;
  cfg.regConfig.retryIntervalSec = 25;
  cfg.regConfig.randomRetryIntervalSec = 5;
  cfg.regConfig.dropCallsOnFail = false;
  for (const auto& pair : {std::pair<std::string, std::string>{"P-Access-Network-Info", "IEEE-802.11"}, {"P-Preferred-Identity", idUri}}) {
    SipHeader header; header.hName = pair.first; header.hValue = pair.second;
    cfg.regConfig.headers.push_back(header);
  }
  cfg.sipConfig.contactParams = ";+u.jio.jfv;+g.3gpp.icsi-ref=\"urn%3Aurn-7%3A3gpp-service.ims.icsi.mmtel\";+g.gsma.rcs.telephony=\"none\";video";
  cfg.sipConfig.proxies.push_back("sip:" + credentials.at("proxyHost").get<std::string>() + ":5068;transport=tls;lr");
  auto authUser = username;
  if (!authUser.empty() && authUser[0] == '+') authUser.erase(0, 1);
  cfg.sipConfig.authCreds.push_back(AuthCredInfo("Digest", "*", authUser, 0, credentials.at("password").get<std::string>()));
  cfg.natConfig.sipOutboundUse = 1;
  cfg.natConfig.sipOutboundInstanceId = "<" + credentials.at("instanceUuid").get<std::string>() + ">";
  cfg.natConfig.udpKaIntervalSec = 15;
  cfg.natConfig.sdpNatRewriteUse = 0;
  cfg.natConfig.mediaStunUse = PJSUA_STUN_USE_DISABLED;
  cfg.natConfig.sipStunUse = PJSUA_STUN_USE_DISABLED;
  cfg.mediaConfig.transportConfig.publicAddress = publicIp;
  cfg.mediaConfig.transportConfig.boundAddress = publicIp;
  cfg.mediaConfig.transportConfig.port = 52000;
  cfg.mediaConfig.transportConfig.portRange = 200;
  cfg.mediaConfig.streamKaEnabled = true;
  cfg.callConfig.prackUse = PJSUA_100REL_OPTIONAL;
  cfg.callConfig.timerUse = PJSUA_SIP_TIMER_OPTIONAL;
  account = std::make_unique<JioAccount>(*this);
  account->create(cfg, true);
}

void State::dial(const std::string& number) {
  if (!registered) throw std::runtime_error("SIP line is not registered");
  if (call) throw std::runtime_error("Another call is active");
  auto digits = destination(number);
  callState = {{"state", "dialing"}, {"remote", digits}, {"direction", "outgoing"}, {"reason", ""}, {"statusCode", 0}};
  call = std::make_unique<JioCall>(*account, *this);
  CallOpParam param(true);
  param.opt.audioCount = 1; param.opt.videoCount = 0; param.opt.textCount = 0;
  for (const auto& pair : {std::pair<std::string, std::string>{"P-Access-Network-Info", "IEEE-802.11"}, {"P-Preferred-Identity", "<sip:" + credentials.at("username").get<std::string>() + ">"}}) {
    SipHeader header; header.hName = pair.first; header.hValue = pair.second;
    param.txOption.headers.push_back(header);
  }
  const auto realm = credentials.value("realm", "").empty() ? credentials.value("homeDomain", "ko.wln.ims.jio.com") : credentials.value("realm", "");
  try {
    call->makeCall("<sip:" + digits + "@" + realm + ">", param);
  } catch (...) {
    call.reset();
    callState["state"] = "idle";
    emitStatus();
    throw;
  }
  emitStatus();
}

void State::answer() {
  if (!call || callState.value("state", "") != "ringing" || callState.value("direction", "") != "incoming")
    throw std::runtime_error("No incoming call is ringing");
  CallOpParam param; param.statusCode = PJSIP_SC_OK; call->answer(param);
  autoAnswerAt = {};
}

void State::hangup() {
  if (!call) return;
  CallOpParam param;
  if (callState.value("state", "") == "ringing" && callState.value("direction", "") == "incoming") param.statusCode = PJSIP_SC_DECLINE;
  call->hangup(param);
}

void State::command(const json& command) {
  const auto name = command.at("type").get<std::string>();
  if (name == "dial" || name == "answer" || name == "hangup") {
    json result = {{"type", "action"}, {"id", command.at("id")}};
    try {
      if (name == "dial") dial(command.at("number").get<std::string>());
      else if (name == "answer") answer();
      else hangup();
    } catch (const Error&) { result["error"] = "SIP could not " + name; }
    catch (const std::exception& error) { result["error"] = error.what(); }
    emit(std::move(result));
  } else if (name == "mic") {
    if (callState.value("state", "") != "active") return;
    auto pcm = decode64(command.at("pcm").get<std::string>());
    if (pcm.size() != FRAME_BYTES) return;
    std::lock_guard lock(mutex);
    if (mic.size() < 50) mic.push(std::move(pcm));
  } else if (name == "status") emitStatus();
  else throw std::runtime_error("Unknown command");
}
} // namespace

int main() {
  State state;
  try {
    std::string line;
    if (!std::getline(std::cin, line)) return 1;
    state.start(json::parse(line));
    std::mutex commandsMutex;
    std::queue<json> commands;
    std::atomic<bool> inputClosed{false};
    std::thread reader([&] {
      while (std::getline(std::cin, line)) {
        try { auto value = json::parse(line); std::lock_guard lock(commandsMutex); commands.push(std::move(value)); }
        catch (const std::exception&) { state.emit({{"type", "error"}, {"message", "Invalid command JSON"}}); }
      }
      inputClosed = true;
    });
    while (!inputClosed) {
      state.endpoint.libHandleEvents(10);
      std::queue<json> pending;
      { std::lock_guard lock(commandsMutex); std::swap(pending, commands); }
      while (!pending.empty()) {
        try { state.command(pending.front()); }
        catch (const std::exception& error) { state.emit({{"type", "error"}, {"message", error.what()}}); }
        pending.pop();
      }
      if (state.autoAnswerAt != std::chrono::steady_clock::time_point{} && std::chrono::steady_clock::now() >= state.autoAnswerAt) state.answer();
      if (state.deleteCall) { state.call.reset(); state.deleteCall = false; }
      state.drain();
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
    reader.join();
    state.call.reset(); state.account.reset(); state.audio.reset();
    state.endpoint.libDestroy();
  } catch (const std::exception& error) {
    std::cout << json({{"type", "error"}, {"message", error.what()}}).dump() << std::endl;
    return 1;
  }
}
