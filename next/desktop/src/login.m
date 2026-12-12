#import <AppKit/AppKit.h>
#import <AuthenticationServices/AuthenticationServices.h>

@interface PlyrLogin : NSObject <ASWebAuthenticationPresentationContextProviding, NSComboBoxDelegate>
@property (strong) ASWebAuthenticationSession *session;
@property (strong) NSWindow *window;
@property (strong) NSURLSessionDataTask *lookup;
@property (strong) NSComboBox *field;
@end

@implementation PlyrLogin
- (ASPresentationAnchor)presentationAnchorForWebAuthenticationSession:(ASWebAuthenticationSession *)session {
    return self.window;
}

- (void)controlTextDidChange:(NSNotification *)notification {
    [self.lookup cancel];
    [NSObject cancelPreviousPerformRequestsWithTarget:self];
    [self performSelector:@selector(suggest) withObject:nil afterDelay:0.3];
}

- (void)suggest {
    NSString *query = self.field.stringValue;
    if (query.length < 2 || [query containsString:@":"] || [query containsString:@" "]) return;
    NSURLComponents *url = [NSURLComponents componentsWithString:@"https://typeahead.waow.tech/xrpc/app.bsky.actor.searchActorsTypeahead"];
    url.queryItems = @[[NSURLQueryItem queryItemWithName:@"q" value:query],
                       [NSURLQueryItem queryItemWithName:@"limit" value:@"5"]];
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url.URL];
    [request setValue:@"plyr.fm desktop" forHTTPHeaderField:@"X-Client"];
    __weak PlyrLogin *weakSelf = self;
    self.lookup = [NSURLSession.sharedSession dataTaskWithRequest:request completionHandler:^(NSData *data, __unused NSURLResponse *response, NSError *error) {
        if (!data || error) return;
        id result = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        if (![result isKindOfClass:NSDictionary.class] || ![result[@"actors"] isKindOfClass:NSArray.class]) return;
        dispatch_async(dispatch_get_main_queue(), ^{
            NSComboBox *field = weakSelf.field;
            if (![field.stringValue isEqualToString:query]) return;
            [field removeAllItems];
            for (id item in result[@"actors"]) {
                if ([item isKindOfClass:NSDictionary.class] && [item[@"handle"] isKindOfClass:NSString.class])
                    [field addItemWithObjectValue:item[@"handle"]];
            }
        });
    }];
    [self.lookup resume];
}
@end

typedef void (*Reply)(void *, const char *);

static NSWindow *playerWindow(void) {
    NSWindow *parent = NSApp.keyWindow ?: NSApp.mainWindow;
    if (!parent) {
        for (NSWindow *window in NSApp.orderedWindows) {
            if (window.visible && window.canBecomeKeyWindow) {
                parent = window;
                break;
            }
        }
    }
    [NSApp activateIgnoringOtherApps:YES];
    [parent makeKeyAndOrderFront:nil];
    return parent;
}

void plyr_prompt(void *context, Reply reply, bool search) {
    PlyrLogin *login = [PlyrLogin new];
    login.window = playerWindow();
    if (!login.window || login.window.attachedSheet) { reply(context, NULL); return; }
    NSAlert *alert = [NSAlert new];
    alert.messageText = search ? @"search tracks" : @"sign in to plyr.fm";
    alert.informativeText = search ? @"search by title or artist" : @"enter your atproto handle or DID";
    NSRect frame = NSMakeRect(0,0,320,30);
    NSTextField *field = search ? [[NSSearchField alloc] initWithFrame:frame] : [[NSComboBox alloc] initWithFrame:frame];
    field.font = [NSFont systemFontOfSize:16];
    field.placeholderString = search ? @"track or artist" : @"you.bsky.social";
    if (!search) {
        login.field = (NSComboBox *)field;
        login.field.delegate = login;
    }
    alert.accessoryView = field;
    alert.window.initialFirstResponder = field;
    [alert addButtonWithTitle:search ? @"search" : @"continue"];
    [alert addButtonWithTitle:@"cancel"];
    [alert beginSheetModalForWindow:login.window completionHandler:^(NSModalResponse result) {
        [login.lookup cancel];
        [NSObject cancelPreviousPerformRequestsWithTarget:login];
        reply(context, result == NSAlertFirstButtonReturn ? field.stringValue.UTF8String : NULL);
    }];
}

void plyr_authorize(const char *target, const char *scheme, const char *handle, void *context, Reply reply) {
    NSURL *url = [NSURL URLWithString:[NSString stringWithUTF8String:target]];
    NSString *callback = [NSString stringWithUTF8String:scheme];
    PlyrLogin *login = [PlyrLogin new];
    login.window = playerWindow();
    if (!login.window || login.window.attachedSheet) { reply(context, NULL); return; }
    NSAlert *alert = [NSAlert new];
    alert.messageText = [NSString stringWithFormat:@"sign in as %s", handle];
    alert.informativeText = @"plyr.fm will verify your account and show your public likes. no posting permissions requested.";
    [alert addButtonWithTitle:[@"continue at " stringByAppendingString:url.host]];
    [alert addButtonWithTitle:@"cancel"];
    [alert beginSheetModalForWindow:login.window completionHandler:^(NSModalResponse result) {
        if (result != NSAlertFirstButtonReturn) {reply(context, NULL); return;}
        login.session = [[ASWebAuthenticationSession alloc] initWithURL:url callbackURLScheme:callback completionHandler:^(NSURL *redirect, __unused NSError *error) {
            reply(context, redirect.absoluteString.UTF8String);
            login.session = nil;
        }];
        login.session.presentationContextProvider = login;
        if (![login.session start]) {
            login.session = nil;
            reply(context, NULL);
        }
    }];
}
