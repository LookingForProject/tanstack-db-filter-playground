import { createRoot } from 'react-dom/client';

import App from './App';
import './styles.css';

// No StrictMode, deliberately: its double-invoked effects would run every
// filter switch twice and pollute the measurement log with phantom entries.
createRoot(document.getElementById('root')!).render(<App />);
