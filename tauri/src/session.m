#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>

typedef void (*Reply)(void *, const char *);

@interface PlyrSession : NSObject <ASWebAuthenticationPresentationContextProviding>
@property (strong) ASWebAuthenticationSession *session;
@property (strong) NSWindow *window;
@property (assign) void *context;
@property (assign) Reply reply;
@end

@implementation PlyrSession
- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession *)session {
    return self.window;
}

- (void)finish:(NSURL *)redirect {
    if (!self.context) return;
    void *context = self.context;
    self.context = NULL;
    self.session = nil;
    self.reply(context, redirect.absoluteString.UTF8String);
}
@end

void plyr_authenticate(NSWindow *window, const char *target, const char *scheme, void *context, Reply reply) {
    PlyrSession *login = [PlyrSession new];
    login.window = window;
    login.context = context;
    login.reply = reply;
    NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:target]];
    NSString *callback = [NSString stringWithUTF8String:scheme];
    login.session = [[ASWebAuthenticationSession alloc] initWithURL:url callbackURLScheme:callback
        completionHandler:^(NSURL *redirect, __unused NSError *error) {
            dispatch_async(dispatch_get_main_queue(), ^{ [login finish:redirect]; });
        }];
    login.session.presentationContextProvider = login;
    if (![login.session start]) [login finish:nil];
}
