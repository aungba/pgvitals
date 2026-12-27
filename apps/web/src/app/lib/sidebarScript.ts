export const SIDEBAR_KEY = "pgvitals-sidebar";
export const SMALL = "small";

/** Runs in <head>, so a minimized sidebar is small from the first paint. */
export const SIDEBAR_SCRIPT = `try{if(localStorage.getItem('${SIDEBAR_KEY}')==='${SMALL}')document.documentElement.setAttribute('data-sidebar','${SMALL}')}catch(e){}`;
