export interface PatientInformation {
  name: string | null;
  ageYears: number | null;
  sex: string | null;
}

export interface Symptom {
  description: string;
  duration: string | null;
}

export interface Diagnosis {
  name: string;
  confirmationStatus: 'suspected' | 'confirmed' | 'ruled_out' | null;
}

/** Preserve the reported units alongside each value. */
export interface VitalSign {
  name: string;
  value: string | null;
  unit: string | null;
}

export interface Medication {
  name: string | null;
  strength: string | null;
  dosage: string | null;
  route: string | null;
  frequency: string | null;
  duration: string | null;
  quantity: string | null;
  specialInstructions: string | null;
}

export interface PrescriptionReview {
  required: boolean;
  reasons: string[];
  missingInformation: string[];
  uncertainInformation: string[];
}

/**
 * Version 1.0 of each independent prescription snapshot.
 * Null means unknown. An empty list means explicitly none. Flag gaps for review.
 */
export interface PrescriptionData {
  patient: PatientInformation | null;
  chiefComplaints: string[] | null;
  symptoms: Symptom[] | null;
  medicalHistory: string[] | null;
  allergies: string[] | null;
  existingMedications: Medication[] | null;
  doctorAssessment: string | null;
  diagnoses: Diagnosis[] | null;
  vitalSigns: VitalSign[] | null;
  prescribedMedications: Medication[] | null;
  recommendedInvestigations: string[] | null;
  medicalAdvice: string[] | null;
  specialistReferrals: string[] | null;
  followUpInstructions: string | null;
  warningSigns: string[] | null;
  review: PrescriptionReview;
}
