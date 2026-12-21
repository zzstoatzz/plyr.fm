Pod::Spec.new do |s|
  s.name           = 'TabHold'
  s.version        = '1.0.0'
  s.summary        = 'Press-and-hold on the native tab bar'
  s.author         = 'plyr.fm'
  s.homepage       = 'https://plyr.fm'
  s.license        = 'MIT'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
