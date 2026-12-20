// The web view owns this handler. Only the isolated playback world can call it.
#import <WebKit/WebKit.h>

API_AVAILABLE(macos(11.0))
@interface HPPTVideoHandler : NSObject <WKScriptMessageHandler>
@end

@implementation HPPTVideoHandler
- (void)userContentController:(WKUserContentController *)controller
      didReceiveScriptMessage:(WKScriptMessage *)message {
    WKFrameInfo *frame = message.frameInfo;
    if (frame.isMainFrame || ![frame.request.URL.scheme isEqualToString:@"hpptdeck"]) return;

    // Run a fixed operation in the requesting frame. No deck script, selectors,
    // URLs or coordinates cross the native boundary. Never activate the window.
    [message.webView evaluateJavaScript:@"globalThis.hpptResumeVideo()"
                               inFrame:frame
                        inContentWorld:message.world
                     completionHandler:nil];
}
@end

// Rust links without clang's availability runtime. Check the actual selectors
// before using the macOS 11 and 12 APIs, including on older Intel machines.
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wunguarded-availability-new"
void hppt_install_video(void *rawView, const char *source) {
    WKWebView *view = (__bridge WKWebView *)rawView;
    if ([view respondsToSelector:@selector(evaluateJavaScript:inFrame:inContentWorld:completionHandler:)]) {
        WKUserContentController *controller = view.configuration.userContentController;
        WKContentWorld *world = [WKContentWorld worldWithName:@"dev.hppt.video"];
        [controller addScriptMessageHandler:[HPPTVideoHandler new] contentWorld:world name:@"resumeVideo"];
        [controller addUserScript:[[WKUserScript alloc]
            initWithSource:[NSString stringWithUTF8String:source]
             injectionTime:WKUserScriptInjectionTimeAtDocumentStart
          forMainFrameOnly:NO inContentWorld:world]];
    }
}

bool hppt_low_power(void) {
    NSProcessInfo *info = NSProcessInfo.processInfo;
    if ([info respondsToSelector:@selector(isLowPowerModeEnabled)]) return info.lowPowerModeEnabled;
    return false;
}
#pragma clang diagnostic pop
