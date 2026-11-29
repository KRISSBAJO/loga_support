// The employee portal and the customer help center are the same pages on two
// hostnames: <workspace>.team.<domain> and <workspace>.help.<domain>.
export const employeePortal = window.location.hostname.split(".")[1] === "team";
