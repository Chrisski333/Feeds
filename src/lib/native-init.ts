/**
 * Must be the very first module imported by `main.tsx`: libraries capture
 * `window.fetch` when they load, so the native network bridge has to be in
 * place before any of them is evaluated.
 */
import { installErrorLogging, installExternalLinks, installNativeFetch } from './native';

installNativeFetch();
installExternalLinks();
installErrorLogging();
