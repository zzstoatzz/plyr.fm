/** React Native ships both of these without types. */
declare module 'react-native/Libraries/Core/ExceptionsManager' {
  type ReportedException = import('./crash-report').ReportedException;
  const ExceptionsManager: { unstable_setExceptionDecorator(decorate: (exception: ReportedException) => ReportedException): void };
  export default ExceptionsManager;
}

declare const ErrorUtils: {
  getGlobalHandler(): (error: unknown, isFatal: boolean) => void;
  setGlobalHandler(handler: (error: unknown, isFatal: boolean) => void): void;
};
