(() => {
  let restore;
  document.addEventListener("frameanno:disarm", () => restore?.());
  document.addEventListener("frameanno:arm", () => {
    restore?.();
    const prototype = HTMLInputElement.prototype;
    const cleanup = [];
    for (const method of ["click", "showPicker", "dispatchEvent"]) {
      const previous = prototype[method];
      if (!previous) continue;
      const descriptor = Object.getOwnPropertyDescriptor(prototype, method);
      function intercept(...args) {
        if (this.type === "file" && (method !== "dispatchEvent" || args[0]?.type === "click")) {
          const request = new MouseEvent("frameanno:picker", { relatedTarget: this, cancelable: true });
          if (!document.dispatchEvent(request)) return method === "dispatchEvent" ? false : undefined;
        }
        return previous.apply(this, args);
      }
      prototype[method] = intercept;
      cleanup.push(() => {
        if (prototype[method] !== intercept) return;
        if (descriptor) Object.defineProperty(prototype, method, descriptor);
        else delete prototype[method];
      });
    }
    const timeout = setTimeout(() => restore?.(), 120000);
    restore = () => {
      clearTimeout(timeout);
      cleanup.forEach(reset => reset());
      restore = undefined;
    };
  });
})();
