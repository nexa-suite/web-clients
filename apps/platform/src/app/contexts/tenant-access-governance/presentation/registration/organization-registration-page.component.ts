import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, DestroyRef, effect, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { NexaButton, NexaLogo, NexaStatusChip, NexaTextField } from 'nexa-ui';
import { OrganizationRegistrationStore } from '../../application/organization-registration.store';

interface RegistrationOption {
  readonly value: string;
  readonly label: string;
  readonly description: string;
  readonly legacy?: boolean;
}

interface RegistrationField {
  readonly key: string;
  readonly label: string;
  readonly placeholder?: string;
  readonly type?: 'text' | 'email';
  readonly helper?: string;
  readonly optional?: boolean;
  readonly maxLength?: number;
  readonly autoComplete?: string;
  readonly options?: readonly RegistrationOption[];
}

interface RegistrationFieldGroup {
  readonly title: string;
  readonly description?: string;
  readonly fields: readonly RegistrationField[];
}

interface RegistrationStep {
  readonly number: number;
  readonly title: string;
  readonly shortTitle: string;
  readonly description: string;
  readonly groups: readonly RegistrationFieldGroup[];
}

const STEPS: readonly RegistrationStep[] = [
  {
    number: 1,
    title: 'Empresa',
    shortTitle: 'Empresa',
    description: 'Identifica la organización que solicita incorporarse a Nexa Operations.',
    groups: [
      {
        title: 'Identidad legal y comercial',
        description: 'Estos datos identifican a tu organización durante la revisión de onboarding.',
        fields: [
          {
            key: 'legalName',
            label: 'Razón social',
            placeholder: 'Ej. Distribuidora Andina S.A.C.',
            maxLength: 160,
            autoComplete: 'organization',
          },
          {
            key: 'displayName',
            label: 'Nombre comercial',
            placeholder: 'Ej. Andina Alimentos',
            maxLength: 160,
          },
          {
            key: 'businessIdentifier',
            label: 'Identificador fiscal',
            placeholder: 'Ej. RUC, NIT o Tax ID',
            optional: true,
            maxLength: 80,
            helper: 'Opcional. Usa el identificador tributario vigente de tu empresa.',
          },
        ],
      },
    ],
  },
  {
    number: 2,
    title: 'Espacio y almacén',
    shortTitle: 'Espacio',
    description: 'Define el espacio operativo inicial y la ubicación del primer almacén.',
    groups: [
      {
        title: 'Espacio de trabajo inicial',
        description: 'El identificador del espacio se usará para ingresar a Nexa Operations.',
        fields: [
          {
            key: 'workspaceName',
            label: 'Nombre del espacio',
            placeholder: 'Ej. Operaciones Lima',
            maxLength: 160,
          },
          {
            key: 'workspaceSlug',
            label: 'Identificador del espacio',
            placeholder: 'ej-operaciones-lima',
            maxLength: 80,
            helper: 'De 3 a 80 letras, números o guiones. Debe ser único en la plataforma.',
          },
        ],
      },
      {
        title: 'Almacén inicial',
        description: 'Primer sitio físico asociado al espacio operativo de la empresa.',
        fields: [
          {
            key: 'storageSiteName',
            label: 'Nombre del almacén',
            placeholder: 'Ej. Centro de Distribución Norte',
            maxLength: 160,
          },
          {
            key: 'storageSiteAddress',
            label: 'Dirección del almacén',
            placeholder: 'Calle, número, distrito y ciudad',
            maxLength: 240,
            autoComplete: 'street-address',
          },
        ],
      },
    ],
  },
  {
    number: 3,
    title: 'Operación',
    shortTitle: 'Operación',
    description: 'Selecciona la categoría operativa principal admitida por el contrato de alta.',
    groups: [
      {
        title: 'Perfil operativo principal',
        description: 'Permite preparar la revisión de tu operación sin activar módulos automáticamente.',
        fields: [
          {
            key: 'operationCategory',
            label: 'Tipo de operación',
            options: [
              {
                value: 'b2bColdChainDistributor',
                label: 'Distribución B2B con cadena de frío',
                description: 'Venta mayorista, preparación de pedidos y despacho con control térmico.',
              },
              {
                value: 'refrigeratedWarehouseOperator',
                label: 'Operación de almacén refrigerado',
                description: 'Gestión de lotes, cámaras frías, conteo y movimientos de inventario.',
              },
              {
                value: 'foodServiceSupplier',
                label: 'Suministro para servicios de alimentación',
                description: 'Abastecimiento recurrente para restaurantes, hoteles y cocinas centrales.',
              },
              {
                value: 'thirdPartyColdStorage',
                label: 'Almacenamiento en frío para terceros',
                description: 'Resguardo, trazabilidad de temperatura y despacho por cuenta de clientes.',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    number: 4,
    title: 'Cuenta fundadora',
    shortTitle: 'Fundador',
    description: 'Persona responsable de solicitar el alta y recibir los accesos tras la activación.',
    groups: [
      {
        title: 'Responsable inicial de la empresa',
        description: 'No se define contraseña en este formulario. Nexa enviará un enlace de configuración únicamente después de activar la empresa.',
        fields: [
          {
            key: 'founderDisplayName',
            label: 'Nombre completo',
            placeholder: 'Ej. Camila Paredes',
            maxLength: 160,
            autoComplete: 'name',
          },
          {
            key: 'founderEmail',
            label: 'Correo de trabajo',
            placeholder: 'nombre@empresa.com',
            type: 'email',
            maxLength: 254,
            autoComplete: 'email',
            helper: 'Tras la activación, Nexa enviará indicaciones a este correo para establecer la contraseña.',
          },
        ],
      },
    ],
  },
  {
    number: 5,
    title: 'Elige un plan',
    shortTitle: 'Plan',
    description: 'Guarda el plan que quieres revisar con Nexa al activar tu empresa.',
    groups: [
      {
        title: 'Planes de Nexa',
        description: 'Registraremos tu preferencia en la solicitud. La contratación y la facturación se acuerdan al activar el servicio.',
        fields: [
          {
            key: 'referencePlan',
            label: 'Plan de referencia',
            options: [
              {
                value: 'Starter',
                label: 'Base',
                description: 'Platform y Operations para catálogo interno, inventario, pedidos y despacho.',
              },
              {
                value: 'Standard',
                label: 'Estándar',
                description: 'Incluye Buyer en web y móvil para que tus clientes consulten el catálogo, compren y sigan sus entregas.',
              },
              {
                value: 'Professional',
                label: 'Professional',
                description: 'Preferencia registrada en una solicitud anterior.',
                legacy: true,
              },
              {
                value: 'Enterprise',
                label: 'Enterprise',
                description: 'Incluye Buyer y permite evaluar integraciones, acceso corporativo y acompañamiento para tu operación.',
              },
            ],
          },
        ],
      },
    ],
  },
  {
    number: 6,
    title: 'Revisión y envío',
    shortTitle: 'Revisión',
    description: 'Verifica todos los datos guardados, revisa los términos vigentes y solicita la activación.',
    groups: [],
  },
];

function stepFields(step: RegistrationStep): readonly RegistrationField[] {
  return step.groups.flatMap((group) => group.fields);
}

@Component({
  selector: 'platform-organization-registration-page',
  standalone: true,
  imports: [RouterLink, NexaButton, NexaLogo, NexaStatusChip, NexaTextField],
  templateUrl: './organization-registration-page.component.html',
  styleUrl: './organization-registration-page.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class OrganizationRegistrationPageComponent {
  private readonly document = inject(DOCUMENT);
  private readonly lifecycle = inject(DestroyRef);
  readonly store = inject(OrganizationRegistrationStore);
  readonly steps = STEPS;
  readonly reviewSteps = STEPS.slice(0, 5);
  readonly current = computed(() => STEPS[this.store.step() - 1]);
  readonly values = signal<Record<string, string>>({});
  readonly fieldErrors = signal<Record<string, string>>({});
  readonly validation = signal('');
  readonly termsAccepted = signal(false);
  readonly readingResumeFile = signal(false);
  readonly resumeFileError = signal('');

  readonly completedCount = computed(() => this.store.draft()?.completedSteps.length ?? 0);
  readonly progressPercent = computed(() => Math.round((this.completedCount() / this.steps.length) * 100));
  readonly publishedTerms = computed(() => (this.store.hasPublishedTerms() ? this.store.terms : null));

  readonly hasAcceptedCurrentTerms = computed(() => {
    const terms = this.publishedTerms();
    const accepted = this.store.draft()?.data['step6'];
    return !!terms
      && accepted?.['termsVersion'] === terms.version
      && accepted?.['termsAccepted'] === true;
  });

  readonly canSubmit = computed(() =>
    this.store.editable()
    && this.termsAccepted()
    && this.hasAcceptedCurrentTerms()
    && (this.store.draft()?.lastCompletedStep ?? 0) === 6,
  );

  readonly statusLabel = computed(() => {
    switch (this.store.draft()?.status) {
      case 'DRAFT': return 'Borrador';
      case 'PENDING_ACTIVATION': return 'Pendiente de activación';
      case 'ACTIVE': return 'Activada';
      case 'REJECTED': return 'Solicitud rechazada';
      case 'SUSPENDED': return 'Suspendida';
      default: return 'Estado recibido';
    }
  });

  readonly statusTone = computed<'neutral' | 'info' | 'success' | 'warning' | 'danger'>(() => {
    switch (this.store.draft()?.status) {
      case 'DRAFT': return 'neutral';
      case 'PENDING_ACTIVATION': return 'warning';
      case 'ACTIVE': return 'success';
      case 'REJECTED': return 'danger';
      case 'SUSPENDED': return 'danger';
      default: return 'info';
    }
  });

  readonly formattedSlugPreview = computed(() => {
    const slug = (this.values()['workspaceSlug'] ?? '').trim();
    return slug || 'tu-espacio';
  });

  constructor() {
    effect(() => {
      const step = this.store.step();
      const saved = this.store.draft()?.data[`step${step}`] ?? {};
      const nextValues: Record<string, string> = {};
      for (const field of stepFields(STEPS[step - 1])) {
        nextValues[field.key] = String(saved[field.key] ?? '');
      }
      this.values.set(nextValues);
      this.fieldErrors.set({});
      this.validation.set('');
      this.termsAccepted.set(this.hasAcceptedCurrentTerms());
    });
  }

  isStepCompleted(stepNumber: number): boolean {
    return (this.store.draft()?.completedSteps ?? []).includes(stepNumber);
  }

  canNavigateTo(stepNumber: number): boolean {
    const draft = this.store.draft();
    if (!draft || draft.status !== 'DRAFT' || this.store.busy() || this.store.unknownOutcome() || this.store.stale()) {
      return false;
    }
    return stepNumber >= 1 && stepNumber <= Math.min(6, draft.lastCompletedStep + 1);
  }

  setValue(key: string, value: string): void {
    if (key === 'workspaceSlug') this.store.clearWorkspaceSlugError();
    this.values.update((current) => ({ ...current, [key]: value }));
    this.fieldErrors.update((errors) => {
      if (!errors[key]) return errors;
      const next = { ...errors };
      delete next[key];
      return next;
    });
    this.validation.set('');
  }

  selectOption(key: string, value: string): void {
    if (!this.store.editable()) return;
    this.setValue(key, value);
  }

  toggleTerms(event: Event): void {
    if (event.target instanceof HTMLInputElement) {
      this.termsAccepted.set(event.target.checked);
    }
  }

  save(event: Event): void {
    event.preventDefault();
    const step = this.current();
    const fields = stepFields(step);
    const trimmed = Object.fromEntries(
      Object.entries(this.values()).map(([key, value]) => [key, value.trim()]),
    );
    const errors: Record<string, string> = {};

    for (const field of fields) {
      const val = trimmed[field.key] ?? '';
      if (!field.optional && !val) {
        errors[field.key] = `Completa ${field.label.toLowerCase()}.`;
      } else if (field.maxLength && val.length > field.maxLength) {
        errors[field.key] = `Usa un máximo de ${field.maxLength} caracteres.`;
      }
    }

    if (step.number === 2 && trimmed['workspaceSlug'] && !/^[A-Za-z0-9-]{3,80}$/.test(trimmed['workspaceSlug'])) {
      errors['workspaceSlug'] = 'Usa entre 3 y 80 letras, números o guiones.';
    }

    if (step.number === 4 && trimmed['founderEmail'] && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed['founderEmail'])) {
      errors['founderEmail'] = 'Introduce un correo de trabajo válido.';
    }

    if (Object.keys(errors).length > 0) {
      this.fieldErrors.set(errors);
      this.validation.set('Revisa los campos señalados antes de guardar este paso.');
      return;
    }

    this.fieldErrors.set({});
    this.validation.set('');
    void this.store.save(step.number, trimmed);
  }

  saveTerms(): void {
    const terms = this.publishedTerms();
    if (!this.termsAccepted() || !terms) return;
    void this.store.save(6, {
      termsVersion: terms.version,
      termsAccepted: true,
    });
  }

  submit(): void {
    if (this.canSubmit()) void this.store.submit();
  }

  downloadResumeFile(): void {
    const content = this.store.createResumeFile();
    if (!content) return;
    const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
    const link = this.document.createElement('a');
    link.href = url;
    link.download = 'nexa-acceso-registro.json';
    this.document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  async openResumeFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.item(0);
    input.value = '';
    if (!file || this.readingResumeFile() || this.store.busy()) return;
    this.resumeFileError.set('');
    this.readingResumeFile.set(true);
    try {
      if (file.size > 4096) throw new Error('Invalid registration access file.');
      const contents: unknown = JSON.parse(await file.text());
      if (!isResumeFile(contents)) throw new Error('Invalid registration access file.');
      if (this.lifecycle.destroyed) return;
      await this.store.resume(contents.registrationId, contents.resumeToken);
    } catch {
      this.resumeFileError.set('El archivo no tiene el formato de acceso de Nexa. Selecciona el archivo que guardaste al crear el registro.');
    } finally {
      this.readingResumeFile.set(false);
    }
  }

  fieldError(key: string): string {
    return this.fieldErrors()[key] || (key === 'workspaceSlug' ? this.store.workspaceSlugError() : '');
  }

  savedValue(stepNumber: number, field: RegistrationField): string {
    const value = String(this.store.draft()?.data[`step${stepNumber}`]?.[field.key] ?? '');
    return field.options?.find((option) => option.value === value)?.label ?? value;
  }

  stepFieldsFor(step: RegistrationStep): readonly RegistrationField[] {
    return stepFields(step);
  }

  formatTimestamp(iso?: string): string {
    if (!iso) return 'Sin fecha';
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return iso;
    return parsed.toLocaleString('es-PE', {
      dateStyle: 'medium',
      timeStyle: 'short',
    });
  }
}

function isResumeFile(value: unknown): value is { registrationId: string; resumeToken: string } {
  if (typeof value !== 'object' || value === null) return false;
  const { registrationId, resumeToken } = value as Record<string, unknown>;
  return typeof registrationId === 'string' &&
    /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(registrationId) &&
    typeof resumeToken === 'string' && /^[\x21-\x7e]{1,512}$/.test(resumeToken);
}
