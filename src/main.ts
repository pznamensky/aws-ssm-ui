import './styles.css';
import { createAwsApi } from './aws';
import { savedAutoReveal, savedRegion } from './config';
import { Session } from './session';
import { createApp } from './view';

const session = new Session(createAwsApi, savedRegion(), savedAutoReveal());
session.setTabVisible(!document.hidden);
const root = document.querySelector<HTMLElement>('#app')!;
createApp(root, session);

window.addEventListener('pagehide', () => session.disconnect());
window.addEventListener('pageshow', () => session.checkExpiry());
document.addEventListener('visibilitychange', () => {
  session.setTabVisible(!document.hidden);
  session.checkExpiry();
});
