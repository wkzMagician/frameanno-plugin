(() => {
  let restore;
  document.addEventListener("frameanno:disarm", () => restore?.());
  document.addEventListener("frameanno:arm", () => {
    restore?.();
    const prototype = HTMLInputElement.prototype;
    const ownClick = Object.getOwnPropertyDescriptor(prototype, "click");
    const previous = prototype.click;
    function click(...args) {
      if (this.type === "file" && !this.isConnected && navigator.userActivation.isActive) {
        const request = new MouseEvent("frameanno:picker", { relatedTarget: this, cancelable: true });
        if (!document.dispatchEvent(request)) return;
      }
      return previous.apply(this, args);
    }
    prototype.click = click;
    const timeout = setTimeout(() => restore?.(), 120000);
    restore = () => {
      clearTimeout(timeout);
      if (prototype.click === click) {
        if (ownClick) Object.defineProperty(prototype, "click", ownClick);
        else delete prototype.click;
      }
      restore = undefined;
    };
  });
})();
