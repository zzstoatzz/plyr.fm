#import <AVFoundation/AVFoundation.h>

static AVPlayer *player;

void audio_stop(void) {
    [player pause];
    player = nil;
}

void audio_start(const char *url, bool muted) {
    audio_stop();
    NSURL *source = [NSURL URLWithString:[NSString stringWithUTF8String:url]];
    if (![source.scheme.lowercaseString isEqualToString:@"https"]) return;
    player = [AVPlayer playerWithURL:source];
    player.muted = muted;
    [player play];
}

void audio_pause(bool paused) {
    if (paused) [player pause];
    else [player play];
}

double audio_duration(void) {
    return CMTimeGetSeconds(player.currentItem.duration);
}

double audio_time(void) {
    return CMTimeGetSeconds(player.currentTime);
}

void audio_seek(double seconds) {
    [player seekToTime:CMTimeMakeWithSeconds(seconds, 600)];
}

int audio_state(void) {
    if (!player || player.status == AVPlayerStatusFailed ||
        player.currentItem.status == AVPlayerItemStatusFailed) return -1;
    if (player.timeControlStatus == AVPlayerTimeControlStatusPlaying) return 1;
    if (player.timeControlStatus == AVPlayerTimeControlStatusWaitingToPlayAtSpecifiedRate) return 0;
    return 2;
}
void audio_volume(float level) { player.volume = level; }
