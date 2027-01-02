// Calls the same NSTextInputClient methods a macOS input method calls, on the page view of this process's own hidden window.
#import <Cocoa/Cocoa.h>
#include <node_api.h>
#include <string>
static NSView *findInput(NSView *v) { if ([v conformsToProtocol:@protocol(NSTextInputClient)] && [NSStringFromClass([v class]) containsString:@"RenderWidgetHostView"]) return v; for (NSView *s in v.subviews) { NSView *f = findInput(s); if (f) return f; } return nil; }
static std::string str(napi_env e, napi_value v) { size_t n; napi_get_value_string_utf8(e, v, nullptr, 0, &n); std::string s(n, 0); napi_get_value_string_utf8(e, v, &s[0], n + 1, &n); return s; }
static napi_value Call(napi_env e, napi_callback_info info) {
  size_t argc = 3; napi_value a[3]; napi_get_cb_info(e, info, &argc, a, nullptr, nullptr);
  void *data; size_t len; napi_get_buffer_info(e, a[0], &data, &len);
  NSView *root = *reinterpret_cast<NSView *__unsafe_unretained *>(data); NSView<NSTextInputClient> *v = (NSView<NSTextInputClient> *)findInput(root.window.contentView ?: root);
  std::string op = str(e, a[1]); NSString *t = @(str(e, a[2]).c_str()); NSString *out = @"";
  if (!v) out = @"no view";
  else if (op == "mark") [v setMarkedText:[[NSAttributedString alloc] initWithString:t attributes:@{NSUnderlineStyleAttributeName : @1}] selectedRange:NSMakeRange(t.length, 0) replacementRange:NSMakeRange(NSNotFound, 0)];
  else if (op == "insert") [v insertText:t replacementRange:NSMakeRange(NSNotFound, 0)];
  else if (op == "unmark") [v unmarkText];
  if (v && op == "ask") { NSRange m = v.markedRange, s = v.selectedRange; NSRange actual = NSMakeRange(NSNotFound, 0); NSAttributedString *sub = m.location == NSNotFound ? nil : [v attributedSubstringForProposedRange:m actualRange:&actual]; NSRect r = [v firstRectForCharacterRange:(m.location == NSNotFound ? s : m) actualRange:nil];
    out = [NSString stringWithFormat:@"hasMarked=%d marked=%@ selected=%@ substring=%@ rect=%@", v.hasMarkedText, m.location == NSNotFound ? @"none" : NSStringFromRange(m), NSStringFromRange(s), sub.string ?: @"nil", NSStringFromRect(r)]; }
  napi_value r; napi_create_string_utf8(e, out.UTF8String, NAPI_AUTO_LENGTH, &r); return r;
}
static napi_value Init(napi_env e, napi_value x) { napi_create_function(e, "call", NAPI_AUTO_LENGTH, Call, nullptr, &x); return x; }
NAPI_MODULE(textinput, Init)
