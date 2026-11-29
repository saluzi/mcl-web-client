import './style.css';
import { App } from './app/App';

declare global {
  interface Window {
    mcl_web?: App;
  }
}

const app = new App();
window.mcl_web = app;