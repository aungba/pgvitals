import { SignUp } from "@clerk/nextjs";
import AuthPage, { clerkLook } from "../../components/AuthPage";

export default function SignUpPage() {
  return <AuthPage><SignUp appearance={clerkLook} /></AuthPage>;
}
