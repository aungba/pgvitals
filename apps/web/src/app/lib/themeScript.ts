export const STORAGE_KEY = "pgvitals-theme";
export const CHANGED = "pgvitals-theme-changed";

/**
 * Runs in <head>, before the first paint, and then keeps the theme up to date.
 * The only thing that sets data-theme on <html>, always to "light" or "dark".
 */
export const THEME_SCRIPT = `(function(){
  var dark=matchMedia('(prefers-color-scheme: dark)');
  function apply(){
    var t=null;try{t=localStorage.getItem('${STORAGE_KEY}')}catch(e){}
    if(t!=='light'&&t!=='dark')t=dark.matches?'dark':'light';
    document.documentElement.setAttribute('data-theme',t);
  }
  apply();
  dark.addEventListener('change',apply);
  addEventListener('storage',apply);
  addEventListener('${CHANGED}',apply);
})();`;
