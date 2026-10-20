import type { LocalDate } from "./entities.ts"

/** GitHub reference's school list; it is a request catalog, not live availability data. */
export interface SchoolFacility {
  id: string
  name: string
  address: string
  facilities: string[]
}

export interface CreateSchoolReservationReq {
  /** Kakao Places ID for live results; legacy catalog IDs remain accepted. */
  schoolId: string
  /** Required with a live Kakao place ID; catalog clients may omit both snapshot fields. */
  schoolName?: string
  schoolAddress?: string
  facilityNames: string[]
  date: LocalDate
  startTime: string
  endTime: string
  purpose: string
  userName: string
  userPhone: string
  message?: string
}

export interface SchoolReservation {
  reservationId: string
  userId: string
  schoolId: string
  schoolName: string
  schoolAddress: string
  facilityNames: string[]
  date: LocalDate
  startTime: string
  endTime: string
  purpose: string
  userName: string
  userPhone: string
  message: string
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED"
  createdAt: string
  updatedAt: string
}
