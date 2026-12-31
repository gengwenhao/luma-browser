#import <AppKit/AppKit.h>
#include <node_api.h>
#include <SDL_events.h>
#include <SDL_hints.h>
#include <stdatomic.h>

static atomic_bool quitting;
static NSString *request;

static int watchQuit(void *unused, SDL_Event *event) {
    if (event->type == SDL_QUIT) quitting = true;
    return 1;
}

// SDL reports keyboard events only for windows. Handle Dock and keyboard
// requests in AppKit while there are none, then give SDL its delegate back.
@interface LumaIdle : NSObject <NSApplicationDelegate>
@end

@implementation LumaIdle
- (BOOL)applicationShouldHandleReopen:(NSApplication *)app hasVisibleWindows:(BOOL)visible {
    request = @"window";
    return NO;
}
@end

static napi_value poll(napi_env env, napi_callback_info info) {
    static id previous, monitor;
    static LumaIdle *idle;
    @autoreleasepool {
        if (!idle) {
            previous = NSApp.delegate;
            idle = [LumaIdle new];
            NSApp.delegate = idle;
            monitor = [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *key) {
                NSUInteger flags = key.modifierFlags;
                if (!(flags & NSEventModifierFlagCommand) ||
                    (flags & (NSEventModifierFlagOption | NSEventModifierFlagControl))) return key;
                BOOL shift = (flags & NSEventModifierFlagShift) != 0;
                NSString *letter = key.charactersIgnoringModifiers.lowercaseString;
                if ([letter isEqual:@"n"]) request = shift ? @"private" : @"window";
                else if ([letter isEqual:@"t"]) request = shift ? @"restore" : @"window";
                else return key;
                return nil;
            }];
        }
        SDL_PumpEvents();
        if (quitting) request = @"quit";
        if (!request) return NULL;

        [NSEvent removeMonitor:monitor];
        NSApp.delegate = previous;
        idle = monitor = previous = nil;
        napi_value result;
        napi_create_string_utf8(env, request.UTF8String, NAPI_AUTO_LENGTH, &result);
        request = nil;
        return result;
    }
}

NAPI_MODULE_INIT() {
    // SDL already forwards Command-W as a key event. Its default Cocoa
    // menu must not performClose: on the same keystroke.
    for (NSMenuItem *item in NSApp.windowsMenu.itemArray) {
        if (item.action == @selector(performClose:)) item.keyEquivalent = @"";
    }
    SDL_SetHint(SDL_HINT_QUIT_ON_LAST_WINDOW_CLOSE, "0");
    SDL_AddEventWatch(watchQuit, NULL);
    napi_value fn;
    napi_create_function(env, "poll", NAPI_AUTO_LENGTH, poll, NULL, &fn);
    return fn;
}
