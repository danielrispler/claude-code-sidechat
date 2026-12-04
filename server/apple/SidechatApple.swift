// sidechat-apple: on-device translation for sidechat's Fast mirror.
//
// Ported from claude-code-fanyi's apple/FanyiApple.swift (MIT, Copyright (c) 2026 jax;
// see THIRD_PARTY_NOTICES.md), with language detection removed.
//
// A long-lived helper that reads one JSON request per line on stdin and writes one JSON
// reply per line on stdout. It translates with the language packs installed in
// System Settings → General → Language & Region → Translation Languages, keeping one
// session per language pair, and exits when stdin closes.
//
//   {"id":1,"op":"status","from":"en","to":"he"}                → {"id":1,"status":"installed"}
//   {"id":2,"op":"translate","from":"en","to":"he","texts":[…]} → {"id":2,"texts":[…]}
//
// Errors come back as {"id":n,"error":"..."}.
import Foundation
import Translation

struct Request: Decodable {
  let id: Int
  let op: String
  var texts: [String]?
  var from: String?
  var to: String?
}

@main
struct SidechatApple {
  static func main() async {
    var sessions: [String: TranslationSession] = [:]
    let decoder = JSONDecoder()

    while let line = readLine(strippingNewline: true) {
      guard !line.isEmpty, let data = line.data(using: .utf8) else { continue }
      guard let req = try? decoder.decode(Request.self, from: data) else {
        reply(["id": NSNull(), "error": "bad request"])
        continue
      }
      do {
        let from = Locale.Language(identifier: req.from ?? "en")
        let to = Locale.Language(identifier: req.to ?? "en")
        switch req.op {
        case "status":
          let status = await LanguageAvailability().status(from: from, to: to)
          reply(["id": req.id, "status": describe(status)])

        case "translate":
          let key = "\(req.from ?? "")>\(req.to ?? "")"
          let session = sessions[key] ?? TranslationSession(installedSource: from, target: to)
          sessions[key] = session
          let texts = req.texts ?? []
          // Blank segments pass through; the rest go in one batch.
          let indices = texts.indices.filter { !texts[$0].trimmingCharacters(in: .whitespaces).isEmpty }
          var out = texts
          if !indices.isEmpty {
            let requests = indices.map { TranslationSession.Request(sourceText: texts[$0], clientIdentifier: String($0)) }
            for response in try await session.translations(from: requests) {
              if let id = response.clientIdentifier, let i = Int(id) { out[i] = response.targetText }
            }
          }
          reply(["id": req.id, "texts": out])

        default:
          throw HelperError("unknown op: \(req.op)")
        }
      } catch {
        reply(["id": req.id, "error": String(describing: error)])
      }
    }
  }

  static func describe(_ status: LanguageAvailability.Status) -> String {
    switch status {
    case .installed: return "installed"
    case .supported: return "supported"
    case .unsupported: return "unsupported"
    @unknown default: return "unknown"
    }
  }

  static func reply(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object),
      let line = String(data: data, encoding: .utf8)
    else { return }
    print(line)
    fflush(stdout)
  }
}

struct HelperError: Error, CustomStringConvertible {
  let description: String
  init(_ description: String) { self.description = description }
}
