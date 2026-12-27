import { SignIn } from "@clerk/nextjs";
import AuthPage, { clerkLook } from "../../components/AuthPage";

export default function SignInPage() {
  return <AuthPage><SignIn appearance={clerkLook} /></AuthPage>;
}
