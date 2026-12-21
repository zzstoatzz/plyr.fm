Pod::Spec.new do |s|
  s.name           = 'PlyrSiri'
  s.version        = '1.0.0'
  s.summary        = 'Carries Siri play requests between the app intents and the player'
  s.author         = 'plyr.fm'
  s.homepage       = 'https://plyr.fm'
  s.license        = 'MIT'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.dependency 'Expo'
  s.frameworks = 'Intents', 'AVFoundation'
  s.source_files = '**/*.swift'
end
