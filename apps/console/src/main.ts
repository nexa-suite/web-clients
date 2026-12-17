import { registerLocaleData } from '@angular/common';
import localeEsPe from '@angular/common/locales/es-PE';
import { LOCALE_ID } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { InternalConsole } from './internal-console';

registerLocaleData(localeEsPe);

bootstrapApplication(InternalConsole, {
  providers: [{ provide: LOCALE_ID, useValue: 'es-PE' }],
}).catch(() => {
  document.body.textContent = 'No se pudo iniciar la consola.';
});
