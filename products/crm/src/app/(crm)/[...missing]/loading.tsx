/**
 * What an unknown address loads into is the not-found screen itself: this page
 * only ever throws `notFound()`, so drawing that screen at once is exact, where
 * the parent's (the Overview's skeleton) jumped to it (Corwin).
 */
export { default } from "../not-found";
